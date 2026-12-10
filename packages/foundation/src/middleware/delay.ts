import type { Request, Response, NextFunction } from "express";

export function delayMiddleware(delayResponses?: number | { minimum: number; maximum: number }) {
  const delayMin = typeof delayResponses === "number" ? delayResponses : delayResponses?.minimum;
  const delayMax = typeof delayResponses === "number" ? undefined : delayResponses?.maximum;

  return async function delayHandler(
    _request: Request,
    _response: Response,
    next: NextFunction,
  ): Promise<void> {
    if (delayMin || delayMax) {
      let timeoutDuration = calculateTimeoutDuration(delayMin, delayMax);
      await new Promise<void>((resolve) => {
        let timeoutHandle: NodeJS.Timeout | undefined = undefined;

        const done = () => {
          if (timeoutHandle) {
            clearTimeout(timeoutHandle);
          }
          resolve();
        };

        timeoutHandle = setTimeout(done, timeoutDuration);
      });
    }
    next();
  };
}

function calculateTimeoutDuration(min: number | undefined, max: number | undefined): number {
  if (min !== undefined && max !== undefined) {
    const timeoutRange = max - min;
    return min + timeoutRange * Math.random();
  }

  // A single delay gets +/- 20% jitter.
  const delay = min ?? max ?? 0;
  return delay * 0.8 + delay * 0.4 * Math.random();
}
