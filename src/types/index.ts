export interface HealthResponse {
  status: "ok";
  service: string;
  timestamp: string;
}

export interface ApiErrorResponse {
  error: string;
}
