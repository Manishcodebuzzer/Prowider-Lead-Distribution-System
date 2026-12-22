export interface ApiFieldError {
  path: string;
  message: string;
}

export interface ApiErrorDetailsObject {
  [key: string]: unknown;
}

export type ApiErrorDetails = readonly ApiFieldError[] | ApiErrorDetailsObject;

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: ApiErrorDetails;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    details?: ApiErrorDetails;
  }) {
    super(params.message);
    this.name = "ApiClientError";
    this.status = params.status;
    this.code = params.code;
    this.details = params.details;
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

interface RequestOptions {
  signal?: AbortSignal;
  headers?: HeadersInit;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseErrorDetails(value: unknown): ApiErrorDetails | undefined {
  if (Array.isArray(value)) {
    const valid = value.filter(
      (item): item is ApiFieldError =>
        isRecord(item) &&
        typeof item.path === "string" &&
        typeof item.message === "string",
    );
    return valid.length > 0 ? valid : undefined;
  }
  if (isRecord(value)) {
    return value;
  }
  return undefined;
}

function getSafeErrorMessage(
  status: number,
  parsedBody: Record<string, unknown> | null,
): string {
  if (parsedBody && typeof parsedBody.error === "string" && parsedBody.error.trim()) {
    return parsedBody.error.trim();
  }
  if (status >= 500) {
    return "The server encountered an unexpected error. Please try again.";
  }
  return `Request failed with status ${status}.`;
}

async function parseJsonSafely(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiClientError({
      status: response.status,
      code: "INVALID_JSON_RESPONSE",
      message: "Received an invalid response from the server.",
    });
  }
}

async function requestRaw(
  url: string,
  init: RequestInit,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw new ApiClientError({
      status: 0,
      code: "NETWORK_ERROR",
      message: "Unable to reach the server. Please check your connection and try again.",
    });
  }

  const parsed = await parseJsonSafely(response);

  if (!response.ok) {
    const errorBody = isRecord(parsed) ? parsed : null;
    const code =
      errorBody && typeof errorBody.code === "string" && errorBody.code.trim()
        ? errorBody.code.trim()
        : response.status >= 500
          ? "SERVER_ERROR"
          : "REQUEST_FAILED";

    throw new ApiClientError({
      status: response.status,
      code,
      message: getSafeErrorMessage(response.status, errorBody),
      details: errorBody ? parseErrorDetails(errorBody.details) : undefined,
    });
  }

  return parsed;
}

/**
 * Performs a GET request and unwraps the standard `{ data: T }` envelope.
 */
export async function apiGet<T>(
  url: string,
  options?: RequestOptions,
): Promise<T> {
  const payload = await requestRaw(url, {
    method: "GET",
    signal: options?.signal,
    headers: options?.headers,
  });

  if (isRecord(payload) && "data" in payload) {
    return payload.data as T;
  }

  throw new ApiClientError({
    status: 502,
    code: "INVALID_RESPONSE_SHAPE",
    message: "Received an unexpected response format from the server.",
  });
}

/**
 * Performs a GET request against a paginated endpoint returning `{ data, pagination }`.
 */
export async function apiGetPaginated<T>(
  url: string,
  options?: RequestOptions,
): Promise<T> {
  const payload = await requestRaw(url, {
    method: "GET",
    signal: options?.signal,
    headers: options?.headers,
  });

  if (isRecord(payload) && "data" in payload && "pagination" in payload) {
    return payload as T;
  }

  throw new ApiClientError({
    status: 502,
    code: "INVALID_RESPONSE_SHAPE",
    message: "Received an unexpected paginated response from the server.",
  });
}

/**
 * Performs a POST request with a JSON body and unwraps the standard `{ data: T }` envelope.
 */
export async function apiPost<TResponse, TBody = unknown>(
  url: string,
  body: TBody,
  options?: RequestOptions,
): Promise<TResponse> {
  const payload = await requestRaw(url, {
    method: "POST",
    body: JSON.stringify(body),
    signal: options?.signal,
    headers: options?.headers,
  });

  if (isRecord(payload) && "data" in payload) {
    return payload.data as TResponse;
  }

  throw new ApiClientError({
    status: 502,
    code: "INVALID_RESPONSE_SHAPE",
    message: "Received an unexpected response format from the server.",
  });
}
