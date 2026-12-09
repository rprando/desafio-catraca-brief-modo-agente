import type pg from 'pg';
import { withTransaction } from '../../db/pool.js';
import { computeAvailableSeats, EventRepository } from './repository.js';
import type { EventRecord, EventWithAvailability, RawEventInput } from './types.js';
import { formatPriceInput, validateEventInput } from './validation.js';

export class EventValidationError extends Error {
  constructor(public readonly errors: string[]) {
    super(errors.join(' '));
    this.name = 'EventValidationError';
  }
}

export class EventNotFoundError extends Error {
  constructor() {
    super('Evento não encontrado.');
    this.name = 'EventNotFoundError';
  }
}

export class EventForbiddenError extends Error {
  constructor() {
    super('Você não tem permissão para acessar este evento.');
    this.name = 'EventForbiddenError';
  }
}

export class EventConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EventConflictError';
  }
}

export class EventService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly eventRepo: EventRepository,
  ) {}

  async listPublicEvents(): Promise<EventWithAvailability[]> {
    return this.eventRepo.listPublished();
  }

  async listOrganizerEvents(organizerId: string): Promise<EventWithAvailability[]> {
    return this.eventRepo.listByOrganizer(organizerId);
  }

  async getOrganizerEvent(
    eventId: string,
    organizerId: string,
  ): Promise<EventWithAvailability> {
    const event = await this.eventRepo.findByIdWithAvailability(eventId);
    if (!event) {
      throw new EventNotFoundError();
    }
    if (event.organizerId !== organizerId) {
      throw new EventForbiddenError();
    }
    return event;
  }

  async createEvent(
    organizerId: string,
    rawInput: RawEventInput,
    options?: { now?: Date },
  ): Promise<EventRecord> {
    const validation = validateEventInput(rawInput, options);
    if (!validation.ok) {
      throw new EventValidationError(validation.errors);
    }

    return this.eventRepo.create({
      ...validation.data,
      organizerId,
    });
  }

  async updateEvent(
    eventId: string,
    organizerId: string,
    rawInput: RawEventInput,
    options?: { now?: Date },
  ): Promise<EventWithAvailability> {
    return withTransaction(this.pool, async (client) => {
      // Lock event row first before inspecting/modifying related state (R03, R07, R11)
      const existing = await this.eventRepo.findByIdForUpdate(eventId, client);
      if (!existing) {
        throw new EventNotFoundError();
      }
      if (existing.organizerId !== organizerId) {
        throw new EventForbiddenError();
      }
      if (existing.status === 'cancelled') {
        throw new EventConflictError('Eventos cancelados não podem ser editados.');
      }

      const mergedInput: RawEventInput = {
        name: rawInput.name !== undefined ? rawInput.name : existing.name,
        startsAt: rawInput.startsAt !== undefined ? rawInput.startsAt : existing.startsAt,
        location: rawInput.location !== undefined ? rawInput.location : existing.location,
        capacity: rawInput.capacity !== undefined ? rawInput.capacity : existing.capacity,
        price:
          rawInput.price !== undefined
            ? rawInput.price
            : formatPriceInput(existing.priceCents),
      };

      const validation = validateEventInput(mergedInput, options);
      if (!validation.ok) {
        throw new EventValidationError(validation.errors);
      }

      const occupiedSeats = await this.eventRepo.countOccupiedSeats(eventId, client);
      if (validation.data.capacity < occupiedSeats) {
        throw new EventValidationError([
          `A lotação não pode ser menor que o número de vagas ocupadas (${occupiedSeats}).`,
        ]);
      }

      const updated = await this.eventRepo.update(eventId, validation.data, client);
      return {
        ...updated,
        occupiedSeats,
        availableSeats: computeAvailableSeats(
          updated.capacity,
          occupiedSeats,
          updated.status,
        ),
      };
    });
  }

  async publishEvent(eventId: string, organizerId: string): Promise<EventRecord> {
    return withTransaction(this.pool, async (client) => {
      const existing = await this.eventRepo.findByIdForUpdate(eventId, client);
      if (!existing) {
        throw new EventNotFoundError();
      }
      if (existing.organizerId !== organizerId) {
        throw new EventForbiddenError();
      }
      if (existing.status === 'cancelled') {
        throw new EventConflictError('Eventos cancelados não podem ser republicados.');
      }
      if (existing.status !== 'draft') {
        throw new EventConflictError('Apenas eventos em rascunho podem ser publicados.');
      }

      return this.eventRepo.updateStatus(eventId, 'published', client);
    });
  }
}
