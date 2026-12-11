// Every request to ecorize goes through `callEcorize`: a plain `fetch` with the connector's API key, JSON in and JSON
// out. The connector protocol is v1 of ecorize's public API, and its reference is at `<ECORIZE_URL>/api/v1/docs`.

export interface Ecorize {
  /** Where ecorize's API is, like `https://api.ecorize.com`. */
  url: string;
  /** The API key of the connector, which ecorize shows when the connector is created. It is all a connector needs. */
  apiKey: string;
  /** Aborts the requests when the connector shuts down. */
  signal: AbortSignal;
}

// How long ecorize may take to answer a request.
const TIMEOUT_MS = 30_000;

/** ecorize answered with an error status, like 400 for an invalid request. */
export class EcorizeError extends Error {
  readonly status: number;
  /** What ecorize answered, like `{ "code": "INVALID_REQUEST", "message": "…", "issues": […] }`. */
  readonly body: unknown;
  /** How long ecorize asks to wait before the next request, from the `Retry-After` header of a 429 or 503. */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    message: string,
    {
      status,
      body,
      retryAfterSeconds,
    }: { status: number; body: unknown; retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = "EcorizeError";
    this.status = status;
    this.body = body;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Sends a request of the connector protocol, like `callEcorize(ecorize, "POST", "/connector/heartbeat", heartbeat)`,
 * and returns what ecorize answered. Throws an `EcorizeError` when ecorize answers with an error status, and the error
 * of `fetch` when it can't be reached at all.
 *
 * The answer is typed as the protocol documents it, without checking it: the connector only reads the fields it needs,
 * so new fields that later versions of ecorize add don't break it.
 */
export async function callEcorize<Answer>(
  ecorize: Ecorize,
  method: "POST" | "PUT",
  path: string,
  body: unknown,
): Promise<Answer> {
  const response = await fetch(
    `${ecorize.url.replace(/\/+$/, "")}/api/v1${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${ecorize.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([
        ecorize.signal,
        AbortSignal.timeout(TIMEOUT_MS),
      ]),
    },
  );

  // Some answers have no body, like the 204 of an error report.
  const text = await response.text();
  let answer: unknown = text;
  try {
    answer = JSON.parse(text);
  } catch {
    // Not JSON, like the error page of a proxy in front of ecorize. It's kept as text, for the error message.
  }

  if (!response.ok) {
    const retryAfter = Number(response.headers.get("Retry-After") ?? "");
    throw new EcorizeError(
      `${method} ${path} answered ${response.status.toString()}: ${answerMessage(answer)}`,
      {
        status: response.status,
        body: answer,
        ...(Number.isFinite(retryAfter) &&
          retryAfter > 0 && { retryAfterSeconds: retryAfter }),
      },
    );
  }
  // Typed as the protocol documents the answer, without checking it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return answer as Answer;
}

/**
 * The message of an error answer of ecorize, `{ code, message, issues? }`, with every problem it lists and where it is,
 * like `The request is invalid. values.3.time: Lies outside the window, which is cleared.`
 */
function answerMessage(answer: unknown) {
  if (typeof answer === "string") return answer.slice(0, 200);
  if (!isRecord(answer) || typeof answer.message !== "string")
    return JSON.stringify(answer);
  const issues = Array.isArray(answer.issues)
    ? answer.issues.flatMap((issue: unknown) =>
        isRecord(issue) &&
        Array.isArray(issue.path) &&
        typeof issue.message === "string"
          ? [`${issue.path.join(".")}: ${issue.message}`]
          : [],
      )
    : [];
  return [answer.message, ...issues].join(" ");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
