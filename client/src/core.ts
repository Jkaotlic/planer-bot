/** Бросается, когда у клиента нет годной сессии — экран показывает приглашение войти. */
export class AuthRequiredError extends Error {}

/**
 * Сетевой сбой — это не ответ сервера, а его отсутствие: `fetch` бросает
 * `TypeError: Failed to fetch` (в Chrome) или «NetworkError…» (в Firefox), и
 * именно эта английская строка доезжала до человека — она кладётся в
 * `Error.message`, а экраны показывают его как есть. Повод дёрнуть эту ветку
 * будничный: рестарт сервера при выкладке или лифт с плохим интернетом.
 *
 * То же правило, что у `refusalText`: то, что читает человек, пишется
 * по-русски. Ответ сервера с кодом мы не трогаем — у него свои переводы.
 */
export const OFFLINE_MESSAGE = "Нет связи с сервером — проверь интернет и попробуй ещё раз.";

/** Откуда брать токен. Мини-апп берёт его из Telegram initData, консоль — из ссылки бота. */
export interface TokenSource {
  get(): Promise<string>;
  clear(): void;
}

export interface TransportOptions {
  baseUrl: string;
  tokenSource: TokenSource;
  /** Инъекция ради тестов; в приложении — глобальный fetch. */
  fetchImpl?: typeof fetch;
  /** Сообщение при 401/403 (у мини-аппа и консоли разные подсказки, как войти заново). */
  authExpiredMessage?: string;
}

export interface Transport {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, payload?: unknown): Promise<T>;
  put<T>(path: string, payload?: unknown): Promise<T>;
  patch<T>(path: string, payload?: unknown): Promise<T>;
  del<T>(path: string): Promise<T>;
}

export function createTransport(opts: TransportOptions): Transport {
  const { baseUrl, tokenSource, fetchImpl, authExpiredMessage = "Сессия истекла — войди заново" } = opts;

  /**
   * Глобальный `fetch` берётся на каждый запрос, а не защёлкивается здесь.
   *
   * Разница видна ровно в одном месте, зато настоящем: транспорт создаётся при
   * загрузке модуля клиента, а подмена `fetch` в тестах случается позже — и
   * захваченная ссылка мимо подмены уводила запрос в настоящую сеть. Тест
   * консоли на текст ошибки сервера так и упал; соседний с ним, наоборот,
   * зеленел по неверной причине (в jsdom настоящий запрос падает сам, и
   * «нет связи» получалось без всякой подмены).
   */
  const doFetch = (input: string, init: RequestInit) => (fetchImpl ?? globalThis.fetch)(input, init);

  async function attempt(path: string, init: RequestInit): Promise<Response> {
    const token = await tokenSource.get();
    try {
      return await doFetch(`${baseUrl}${path}`, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
      });
    } catch {
      throw new Error(OFFLINE_MESSAGE);
    }
  }

  async function send(path: string, init: RequestInit): Promise<unknown> {
    let res = await attempt(path, init);
    // JWT живёт шесть часов, вебвью Telegram — дольше. Одна повторная попытка со
    // свежим токеном — та же, что у `authorizedFetch` мини-аппа: без неё экраны
    // на этом транспорте после простоя отвечали «Сессия истекла — войди заново»,
    // а войти заново в мини-аппе нечем. Консоли повтор ничего не ломает: её
    // источник после сброса либо сам попросит войти, либо вернёт тот же токен,
    // и второй 401 скажет то же, что и раньше.
    if (res.status === 401) {
      tokenSource.clear();
      res = await attempt(path, init);
    }
    if (!res.ok) throw await toError(res, tokenSource, authExpiredMessage);
    return await res.json();
  }

  const withJson =
    (method: string) =>
    <T>(path: string, payload?: unknown): Promise<T> =>
      send(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }) as Promise<T>;

  return {
    get: <T>(path: string) => send(path, {}) as Promise<T>,
    post: withJson("POST"),
    put: withJson("PUT"),
    patch: withJson("PATCH"),
    del: <T>(path: string) => send(path, { method: "DELETE" }) as Promise<T>,
  };
}

/** Маппит неуспешный ответ в ошибку; 401/403 гасит сессию и просит войти заново. */
async function toError(res: Response, tokenSource: TokenSource, authExpiredMessage: string): Promise<Error> {
  if (res.status === 401 || res.status === 403) {
    tokenSource.clear();
    return new AuthRequiredError(authExpiredMessage);
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return new Error(body.error ?? `Не удалось выполнить запрос: сервер ответил ${res.status}.`);
}
