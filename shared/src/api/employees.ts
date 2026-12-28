import { z } from "zod";

/**
 * Коллега глазами работника: только имя. Ни телеграма, ни дат рождения.
 *
 * Назван `employeeBrief`, а не `employee`, потому что имя `employeeSchema` уже
 * занято в `shared/src/types.ts` — там оно описывает ряд таблицы, а не ответ
 * ручки. Два `export *` из одного `shared/src/index.ts` погасили бы оба имени
 * молча, и это заметил бы не компилятор, а тот, у кого перестал резолвиться
 * импорт.
 */
export const employeeBriefSchema = z
  .object({
    id: z.number().int(),
    displayName: z.string(),
  })
  .strict();
export type EmployeeBriefDto = z.infer<typeof employeeBriefSchema>;

/**
 * Работник глазами админа.
 *
 * `address` вычисляется, а не хранится: карточка показывает, как бот к человеку
 * обратится на самом деле, — так видно, кому обращение ещё не задано.
 *
 * Ряд таблицы шире этого списка, и лишние колонки сюда уезжали целиком:
 * `tgUsername`, `tgFirstName`, `phone`, `prepBufferMin`, `inviteToken`,
 * `archivedAt`, `rosterOrder`, `createdAt`. `inviteToken` среди них — не просто
 * лишнее поле, а ключ привязки чужого телеграма к работнику.
 *
 * `remindersEnabled` в этом списке был до 2026-08-28 и вернулся осознанно: без
 * него админ не мог увидеть, доходят ли до человека сообщения бота вообще. Трое
 * месяцами не получали напоминаний, а в консоли выглядели обычными работниками —
 * и понять это удалось только запросом к живой базе.
 */
export const adminEmployeeSchema = z
  .object({
    id: z.number().int(),
    displayName: z.string(),
    preferredName: z.string().nullable(),
    address: z.string(),
    isAdmin: z.boolean(),
    isActive: z.boolean(),
    telegramUserId: z.number().int().nullable(),
    birthDate: z.string().nullable(),
    excludedFromAssignment: z.boolean(),
    excludedFromSwaps: z.boolean(),
    /** Роль «Наблюдатель»: смотрит график, ведёт свой, шлёт анонсы — вне
     *  раздачи, обменов и передачи смен. Снятие роли не трогает исключения
     *  выше — они остаются такими же, как были до неё. */
    isObserver: z.boolean(),
    /** Тумблер «веду свой график сам», доступный только наблюдателю. Хранится
     *  и отдаётся всегда — снятая роль его не обнуляет, чтобы значение не
     *  терялось при повторном включении. */
    selfScheduleEnabled: z.boolean(),
    /** Личная галочка «пиши мне вечером про завтрашнюю смену». Чек-лист
     *  дежурного она не глушит — это рабочая инструкция, см. `checklist-tick`. */
    remindersEnabled: z.boolean(),
    /** Когда Telegram впервые ответил «бот заблокирован» (ISO), `null` —
     *  достижим. Необязательное в типе, чтобы старые фикстуры не ломались;
     *  сервер отдаёт его всегда. */
    botBlockedAt: z.string().nullable().optional(),
  })
  .strict();
export type AdminEmployeeDto = z.infer<typeof adminEmployeeSchema>;

export const employeesResponseSchema = z
  .object({ employees: z.array(employeeBriefSchema) })
  .strict();
export type EmployeesResponse = z.infer<typeof employeesResponseSchema>;

export const adminEmployeesResponseSchema = z
  .object({ employees: z.array(adminEmployeeSchema) })
  .strict();
export type AdminEmployeesResponse = z.infer<typeof adminEmployeesResponseSchema>;

/** Ответ правки и смены прав: тот же работник, что и в списке. */
export const adminEmployeeResponseSchema = z.object({ employee: adminEmployeeSchema }).strict();
export type AdminEmployeeResponse = z.infer<typeof adminEmployeeResponseSchema>;

/**
 * Ответ создания работника.
 *
 * Токен приглашения здесь намеренно и отдельным полем: админ только что завёл
 * человека, и ссылка нужна ему сразу. Внутри `employee` его быть не должно —
 * там он ехал вторым, незамеченным путём вместе с восемью прочими колонками
 * ряда, и `.strict()` на `adminEmployeeSchema` это теперь запрещает.
 *
 * `inviteLink` необязателен не по забывчивости: без `botUsername` в конфиге
 * сервер собрать её не из чего, и это нормальное состояние.
 */
export const createEmployeeResponseSchema = z
  .object({
    employee: adminEmployeeSchema,
    inviteToken: z.string(),
    inviteLink: z.string().nullable(),
  })
  .strict();
export type CreateEmployeeResponse = z.infer<typeof createEmployeeResponseSchema>;

/** Ответ выдачи приглашения: только ключ и ссылка, без работника рядом. */
export const employeeInviteResponseSchema = z
  .object({ inviteToken: z.string(), inviteLink: z.string().nullable() })
  .strict();
export type EmployeeInviteResponse = z.infer<typeof employeeInviteResponseSchema>;

/** Ответ отвязки Telegram: обновлённый работник и новая ссылка-приглашение. */
export const unlinkEmployeeResponseSchema = z
  .object({
    employee: adminEmployeeSchema,
    inviteToken: z.string(),
    inviteLink: z.string().nullable(),
  })
  .strict();
export type UnlinkEmployeeResponse = z.infer<typeof unlinkEmployeeResponseSchema>;

/** Перевод кодов отказа ручек работников в понятные русские фразы. */
export function employeeRefusalText(message: string): string {
  switch (message) {
    case "last_admin":
      return "Это последний админ — сначала назначь админом кого-то ещё.";
    case "archived":
      return "Работник в архиве — сначала верни его из архива.";
    case "already_linked":
      return "Телеграм уже привязан — ссылка больше не нужна.";
    case "not_linked":
      return "Телеграм ещё не привязан.";
    case "not_found":
      return "Такой записи больше нет — обнови экран.";
    default:
      return message;
  }
}
