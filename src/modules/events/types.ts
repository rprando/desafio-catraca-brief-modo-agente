export type EventStatus = 'draft' | 'published' | 'cancelled';

export interface EventRecord {
  id: string;
  organizerId: string;
  name: string;
  startsAt: Date;
  location: string;
  capacity: number;
  priceCents: number;
  status: EventStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface EventWithAvailability extends EventRecord {
  occupiedSeats: number;
  availableSeats: number;
}

export interface RawEventInput {
  name?: unknown;
  startsAt?: unknown;
  location?: unknown;
  capacity?: unknown;
  price?: unknown;
}

export interface ValidatedEventInput {
  name: string;
  startsAt: Date;
  location: string;
  capacity: number;
  priceCents: number;
}
