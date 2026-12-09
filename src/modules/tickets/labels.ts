export type TicketStatus =
  | 'pending'
  | 'confirmed'
  | 'declined'
  | 'cancelled'
  | 'refunded';

export type TicketChannel = 'vitrine' | 'partner_api';

export function formatTicketStatusPtBr(status: TicketStatus): string {
  switch (status) {
    case 'pending':
      return 'pendente';
    case 'confirmed':
      return 'confirmado';
    case 'declined':
      return 'recusado';
    case 'cancelled':
      return 'cancelado';
    case 'refunded':
      return 'estornado';
  }
}
