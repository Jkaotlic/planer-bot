import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@telegram-apps/sdk-react", () => ({
  initDataRaw: () => "signed-init-data",
  restoreInitData: () => undefined,
  isThemeParamsDark: false,
  useSignal: () => false,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("real team schedule client", () => {
  it("loads roster and shifts with one authenticated GET and joins employee names", async () => {
    const requests: Array<{ url: string; method: string }> = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requests.push({ url, method });

      if (url.endsWith("/api/auth")) {
        return new Response(JSON.stringify({ token: "test-token" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/team/schedule?")) {
        return new Response(JSON.stringify({
          employees: [
            { id: 7, displayName: "Анна Тестова", rosterOrder: 0 },
          ],
          shifts: [
            {
              id: 41,
              date: "2026-07-27",
              start: "09:00",
              end: "18:00",
              endDate: null,
              category: "shift",
              title: "День",
              location: null,
              templateId: 2,
              employeeId: 7,
            },
          ],
        }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const { realClient } = await import("./client");
    const schedule = await realClient.getTeamSchedule("2026-07-27", "2026-08-02");

    expect(schedule.shifts[0]?.employeeName).toBe("Анна Тестова");
    expect(requests.filter((request) => request.method === "GET")).toEqual([
      {
        url: "/api/team/schedule?from=2026-07-27&to=2026-08-02",
        method: "GET",
      },
    ]);
    expect(requests.some((request) => request.url.includes("/api/employees"))).toBe(false);
  });
});

describe("real notice prefs client", () => {
  it("reads GET /api/me/notifications and writes PATCH with {kind, enabled}", async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, method, body });

      if (url.endsWith("/api/auth")) {
        return new Response(JSON.stringify({ token: "test-token" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/api/me/notifications") && method === "GET") {
        return new Response(
          JSON.stringify({
            kinds: [{ kind: "swaps", title: "Обмены сменами", hint: "Кто с кем поменялся сменами.", enabled: true }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/api/me/notifications") && method === "PATCH") {
        return new Response(JSON.stringify({ kind: "swaps", enabled: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const { realClient } = await import("./client");

    const prefs = await realClient.getNoticePrefs();
    expect(prefs.kinds).toEqual([
      { kind: "swaps", title: "Обмены сменами", hint: "Кто с кем поменялся сменами.", enabled: true },
    ]);

    const saved = await realClient.setNoticePref("swaps", false);
    expect(saved).toEqual({ kind: "swaps", enabled: false });

    // Метод, путь и тело — перепутать любой из трёх значило бы молча выключить
    // не тот вид письма или вовсе не дойти до сервера.
    expect(requests.filter((request) => request.url.endsWith("/api/me/notifications"))).toEqual([
      { url: "/api/me/notifications", method: "GET", body: undefined },
      { url: "/api/me/notifications", method: "PATCH", body: { kind: "swaps", enabled: false } },
    ]);
  });
});

describe("real announcements client", () => {
  it("posts {text, audience} to /api/announcements and hands back the server's report unchanged", async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, method, body });

      if (url.endsWith("/api/auth")) {
        return new Response(JSON.stringify({ token: "test-token" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/api/announcements") && method === "POST") {
        return new Response(
          JSON.stringify({ delivered: 2, intended: 3, unreachable: ["Марк Волков"], archivedCount: 0 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const { realClient } = await import("./client");
    const result = await realClient.sendAnnouncement("Завтра собрание в 10:00", [2, 3, 4]);

    expect(result).toEqual({ delivered: 2, intended: 3, unreachable: ["Марк Волков"], archivedCount: 0 });
    // Путь без /admin/: рассылать умеют и наблюдатели, которым админский
    // префикс закрыт сплошным гейтом — перепутать путь значило бы молча не
    // дойти до сервера для них.
    expect(requests.filter((request) => request.url.endsWith("/api/announcements"))).toEqual([
      {
        url: "/api/announcements",
        method: "POST",
        body: { text: "Завтра собрание в 10:00", audience: [2, 3, 4] },
      },
    ]);
  });

  it("reads the recipient list from /api/announcements/recipients, not the admin employee list", async () => {
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.endsWith("/api/auth")) {
        return new Response(JSON.stringify({ token: "test-token" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/api/announcements/recipients") && method === "GET") {
        return new Response(
          JSON.stringify({ recipients: [{ id: 2, displayName: "Игорь", reachable: true }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const { realClient } = await import("./client");
    const recipients = await realClient.getAnnouncementRecipients();

    expect(recipients).toEqual([{ id: 2, displayName: "Игорь", reachable: true }]);
  });
});

describe("QR-код: real client", () => {
  function stubFetch(log: Array<{ url: string; method: string; body: unknown }>) {
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/auth")) {
        return new Response(JSON.stringify({ token: "test-token" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      log.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith("/api/my/qr-style")) {
        return new Response(JSON.stringify({ qrStyle: { shape: "dots", color: "blue" } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/api/my/qr")) {
        return new Response(JSON.stringify({ error: "Не чаще раза в 5 секунд — подожди немного" }), { status: 429, headers: { "content-type": "application/json" } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
  }

  it("setQrStyle шлёт форму, цвет и логотип без подписи", async () => {
    const log: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(log);
    const { realClient } = await import("./client");
    const saved = await realClient.setQrStyle({ shape: "dots", color: "blue", logo: "sber", caption: "x" } as never);
    expect(saved).toEqual({ shape: "dots", color: "blue" });
    expect(log).toEqual([{ url: expect.stringMatching(/\/api\/my\/qr-style$/), method: "PUT", body: { shape: "dots", color: "blue", logo: "sber" } }]);
  });

  it("sendQrToMe шлёт POST с текстом и стилем и отдаёт отказ сервера его словами", async () => {
    const log: Array<{ url: string; method: string; body: unknown }> = [];
    stubFetch(log);
    const { realClient } = await import("./client");
    await expect(realClient.sendQrToMe("https://example.com", { shape: "soft", color: "green", caption: "Сбор" }))
      .rejects.toThrow("Не чаще раза в 5 секунд");
    expect(log[0]).toEqual({
      url: expect.stringMatching(/\/api\/my\/qr$/),
      method: "POST",
      body: { text: "https://example.com", style: { shape: "soft", color: "green", caption: "Сбор" } },
    });
  });

  it("getBootstrap маппит сырые обмены через toSwapRequest", async () => {
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/auth")) {
        return new Response(JSON.stringify({ token: "test-token" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/api/bootstrap?")) {
        return new Response(
          JSON.stringify({
            me: { id: 1, displayName: "Аня", isAdmin: false },
            myShifts: { shifts: [] },
            teamSchedule: { employees: [], shifts: [], calendar: [] },
            templates: { templates: [] },
            swaps: {
              swaps: [
                {
                  id: 10,
                  direction: "incoming",
                  status: "pending",
                  message: null,
                  createdAt: "2026-12-28T10:00:00.000Z",
                  counterpartyName: null,
                  yourShift: { id: 100, date: "2026-12-28", start: "07:00", end: "16:00", title: "Утро", category: "shift", employeeId: 1 },
                  theirShift: { id: 200, date: "2026-12-29", start: "12:00", end: "21:00", title: "Вечер", category: "shift", employeeId: 2 },
                },
              ],
            },
            weekendSlots: { slots: [] },
            weekendOffers: { offers: [] },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const { realClient } = await import("./client");
    const boot = await realClient.getBootstrap("2026-12-28", "2027-01-03");
    expect(boot.swaps[0]?.counterpartyName).toBe("Коллега");
    expect(boot.swaps[0]?.yourShift?.category).toBe("shift");
  });
});
