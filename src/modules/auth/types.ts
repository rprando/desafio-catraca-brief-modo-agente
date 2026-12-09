export type UserRole = 'organizer' | 'participant';

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

export interface UserRecord extends AuthenticatedUser {
  passwordHash: string;
  createdAt: Date;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthenticatedUser | null;
  }
}
