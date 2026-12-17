export type ValidateRefreshTokenResult =
  { isValid: true; userId: string; sessionId: string } | { isValid: false };

export interface SessionEntry {
  id?: string;
  userId: string;
  sessionId: string;
  deviceId?: string;
  origin: string;
  /** The login family; null on rows created before families existed. */
  familyId?: string | null;
  childId?: string | null;
  type?: 'refresh' | 'session';
  status?: 'active' | 'rotated' | 'revoked';
  metadata?: Record<string, unknown> | null;
  expiresAt: Date;
  absoluteExpiresAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface OriginSessionManagerService {
  generateRefreshToken(
    userId: string,
    deviceId: string | undefined,
    options?: { type?: 'refresh' | 'session'; metadata?: Record<string, unknown> }
  ): Promise<{ token: string; sessionId: string; familyId: string; absoluteExpiresAt: string }>;
  generateAccessToken(refreshToken: string): Promise<{ token: string } | { error: string }>;
  rotateRefreshToken(refreshToken: string): Promise<
    | {
        token: string;
        sessionId: string;
        absoluteExpiresAt: string;
        type: 'refresh' | 'session';
      }
    | { error: string }
  >;
  validateAccessToken(token: string):
    | {
        isValid: true;
        payload: { userId: string; sessionId: string; type: 'access'; exp: number; iat: number };
      }
    | {
        isValid: false;
        payload: null;
      };
  validateRefreshToken(token: string): Promise<ValidateRefreshTokenResult>;
  invalidateRefreshToken(userId: string, deviceId?: string): Promise<void>;
  listSessions(userId: string): Promise<SessionEntry[]>;
  revokeSessionById(userId: string, sessionId: string): Promise<boolean>;
  isSessionActive(sessionId: string): Promise<boolean>;
  /**
   * The row behind `sessionId` (any status) when it belongs to this origin, with `familyId`
   * resolved: a row created before families existed is its own family.
   */
  findSession(sessionId: string): Promise<(SessionEntry & { familyId: string }) | null>;
  /** Deletes every row of one login family of the user, whatever its status, in one statement. */
  invalidateFamily(userId: string, familyId: string): Promise<void>;
  /**
   * Deletes every row of the user for this origin, whatever its status, except the rows of family
   * `keepFamilyId`, in one statement.
   */
  invalidateOtherFamilies(userId: string, keepFamilyId: string): Promise<void>;
}

export interface SessionManagerService {
  generateSessionId(): string;
  defineOrigin(origin: string, config: any): void;
  hasOrigin(origin: string): boolean;
  (origin: string): OriginSessionManagerService;
}
