export type LogLevel = 'debug' | 'info' | 'notice' | 'warning' | 'error';

export interface ExtraLike {
  sendNotification?: (n: unknown) => Promise<void> | void;
}

/**
 * Best-effort `notifications/message` emitter. Used by tools to narrate progress
 * during long-running calls (Splunk job polling, Bitbucket diff scans, etc.) so
 * the developer in the IDE sees what's happening instead of staring at silence.
 */
export async function log(extra: ExtraLike | undefined, message: string, level: LogLevel = 'info'): Promise<void> {
  if (!extra?.sendNotification) return;
  try {
    await extra.sendNotification({
      method: 'notifications/message',
      params: { level, logger: 'incops', data: message },
    });
  } catch {
    // notifications are best-effort; never throw out of a tool handler because of one
  }
}
