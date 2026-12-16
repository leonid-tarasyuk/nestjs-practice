export interface NotificationMessage {
  to: string;
  subject: string;
  text: string;
}

/**
 * A delivery channel (email, Slack, SMS...).
 * Register new implementations under NOTIFICATION_CHANNELS to plug them in.
 */
export interface NotificationChannel {
  readonly name: string;
  send(message: NotificationMessage): Promise<void>;
}

export const NOTIFICATION_CHANNELS = Symbol('NOTIFICATION_CHANNELS');
