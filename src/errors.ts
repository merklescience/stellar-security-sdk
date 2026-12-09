export class MerkleScienceError extends Error {
  readonly status: number | undefined;
  readonly body: unknown;
  readonly retryable: boolean;
  constructor(message: string, opts: { status?: number; body?: unknown; retryable?: boolean } = {}) {
    super(message);
    this.name = "MerkleScienceError";
    this.status = opts.status;
    this.body = opts.body;
    this.retryable = opts.retryable ?? false;
  }
}

/** 401/403 - missing, invalid or unauthorised API key. */
export class AuthenticationError extends MerkleScienceError {
  constructor(status: number, body: unknown) {
    super("Merkle Science API rejected the API key", { status, body });
    this.name = "AuthenticationError";
  }
}

/** 429 from the API, or the SDK's local limiter refused to queue the call. */
export class RateLimitError extends MerkleScienceError {
  readonly retryAfterMs: number | undefined;
  constructor(message: string, retryAfterMs?: number, status?: number, body?: unknown) {
    super(message, { status, body, retryable: true });
    this.name = "RateLimitError";
    this.retryAfterMs = retryAfterMs;
  }
}

/** 400 - request rejected (bad address format, unsupported chain, etc). */
export class ValidationError extends MerkleScienceError {
  constructor(message: string, status?: number, body?: unknown) {
    super(message, { status, body });
    this.name = "ValidationError";
  }
}

/** Network failure or timeout before a response arrived. */
export class NetworkError extends MerkleScienceError {
  constructor(message: string, cause?: unknown) {
    super(message, { retryable: true });
    this.name = "NetworkError";
    (this as { cause?: unknown }).cause = cause;
  }
}
