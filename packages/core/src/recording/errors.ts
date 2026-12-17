export class EventCaptureTimeoutError extends Error {
  readonly missingEventTypes: string[];
  readonly observedEventTypes: string[];

  constructor(missingEventTypes: string[], observedEventTypes: string[], timeoutMs: number) {
    super(
      `Timed out after ${timeoutMs}ms waiting for expected webhook events.\n` +
        `  Missing:  ${missingEventTypes.join(", ")}\n` +
        `  Observed: ${observedEventTypes.length > 0 ? observedEventTypes.join(", ") : "(none)"}`,
    );
    this.name = "EventCaptureTimeoutError";
    this.missingEventTypes = missingEventTypes;
    this.observedEventTypes = observedEventTypes;
  }
}
