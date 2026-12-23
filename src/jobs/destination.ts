import { messageOf, type News } from '../reports/message.js';

/** Where notifications go. Its address may hold a secret, so it is never logged. */
export interface Destination {
  request(
    key: string,
    news: News,
  ): { url: string; headers?: Record<string, string>; body: object };
  /** The seconds that a 429 asks to wait, if it says so. */
  waitOf?(response: Response): Promise<number>;
}

/** The receiver drops repeats by the key. */
export const webhook = (url: string): Destination => ({
  request: (key, news) => ({
    url,
    headers: { 'Idempotency-Key': key },
    body: { key, ...news },
  }),
});

/** Telegram knows no key: a message whose answer got lost may arrive twice. */
export const telegram = (to: { token: string; chat: string }): Destination => ({
  request: (_, news) => ({
    url: `https://api.telegram.org/bot${to.token}/sendMessage`,
    body: { chat_id: to.chat, text: messageOf(news) },
  }),
  waitOf: async (response) =>
    Number(Object(await response.json()).parameters?.retry_after),
});
