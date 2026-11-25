/** A non-JSON 500 can be the local proxy reporting an upstream connection reset. */
export function isTransientGatewayResponse(response: Response): boolean {
  return [502, 503, 504].includes(response.status) ||
    (response.status === 500 && !response.headers.get("Content-Type")?.toLowerCase().includes("json"));
}
