import { useEffect, useState } from "react";
import { Input } from "@telegram-apps/telegram-ui";
import {
  FOOD_CASH_MARK, FOOD_PAID_MARKED, FOOD_QTY_MAX, FOOD_TEXT_MAX, FOOD_UNMARK_QUESTION, cancelOrderQuestion, closeOrderQuestion, formatMoney, itemLines, menuItemLabel, orderDishLines, myOrderPayment,
  myOrderEmptyText, orderHeadline, orderPersonBlock, orderStatusLabel, payHintLine, priceDigits, remindResultText,
} from "@planer/shared";
import { apiClient, type OrderView } from "../../api/client";
import { ConfirmButton } from "../../components/ConfirmButton";
import { useTelegramBack } from "../../lib/telegram-back";
import { ActionButton, Card, CheckRow, Group, Hint } from "../../ui";

/**
 * Один заказ. Участнику — меню кнопками, своё блюдо, свои позиции с
 * количеством. Запускающему сверх того — сводка, «кто сколько» и закрытие.
 * Сюда же ведёт «✍️ Своё блюдо» из письма бота (`?screen=orders&order=<id>`).
 */
export function OrderScreen({ orderId, onBack }: { orderId: number; onBack(): void }) {
  const [order, setOrder] = useState<OrderView | null>(null);
  // Отдельно от `order`: сообщение сервера («заказ не найден», офлайн) не
  // заменяется общей заглушкой, а «Повторить» — та же кнопка, что у списка
  // («Заказы и опросы») и у списка мест — нужна тут по той же причине: тап
  // может провалиться из-за рестарта сервера при выкладке, а не потому, что
  // заказа правда нет.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customName, setCustomName] = useState("");
  const [customPrice, setCustomPrice] = useState("");
  const [remindResult, setRemindResult] = useState<string | null>(null);
  useTelegramBack(onBack, !busy);

  useEffect(() => {
    let alive = true;
    setOrder(null);
    setLoadError(null);
    apiClient.getOrder(orderId)
      .then((o) => { if (alive) setOrder(o); })
      .catch((err) => { if (alive) setLoadError(err instanceof Error ? err.message : "Не удалось загрузить заказ."); });
    return () => { alive = false; };
  }, [orderId, loadAttempt]);

  async function run(action: () => Promise<OrderView>) {
    setBusy(true);
    setError(null);
    setRemindResult(null);
    try {
      setOrder(await action());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не получилось");
      // Гонка тика и ручного действия (Review Focus №1, как в `PollCard`):
      // сервер мог закрыть заказ между рендером и тапом — перечитываем его,
      // чтобы погашенные кнопки исчезли сами, а не висели активными до
      // следующего открытия экрана. Отказ перечитывания не страшен: старое
      // состояние экрана остаётся, а текст ошибки уже показан.
      try {
        const fresh = await apiClient.getOrder(orderId);
        if (fresh) setOrder(fresh);
      } catch {
        /* оставляем прежний `order` — хотя бы кнопки и текст ошибки видны */
      }
    } finally {
      setBusy(false);
    }
  }

  /** Дожим отдаёт не заказ, а сколько дошло/сколько ждём — «Кто сдал»
   *  перечитывается сама по себе позже (тик или открытие экрана заново);
   *  здесь только строка результата. Отказ и гонка с тиком — тот же приём,
   *  что у `run`. */
  async function runRemind(id: number) {
    setBusy(true);
    setError(null);
    setRemindResult(null);
    try {
      setRemindResult(remindResultText(await apiClient.remindOrderUnpaid(id)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не получилось");
      try {
        const fresh = await apiClient.getOrder(orderId);
        if (fresh) setOrder(fresh);
      } catch {
        /* оставляем прежний `order` — хотя бы кнопки и текст ошибки видны */
      }
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="ui-page">
        <div>{loadError}</div>
        <div style={{ display: "flex", gap: 8, paddingTop: 8 }}>
          <ActionButton compact kind="quiet" onClick={onBack}>‹ Назад</ActionButton>
          <ActionButton compact kind="quiet" onClick={() => setLoadAttempt((n) => n + 1)}>Повторить</ActionButton>
        </div>
      </div>
    );
  }
  if (order === null) return <div className="ui-page"><Hint>Загружаю заказ…</Hint></div>;

  const status = orderStatusLabel(order);
  const pay = myOrderPayment(order);
  return (
    <div className="ui-page">
      <ActionButton compact kind="quiet" onClick={onBack}>‹ Назад</ActionButton>
      <h1 className="ui-screen__title">🍱 {orderHeadline(order)}</h1>
      {/* Нижний отступ: `ui-page` не ставит зазор между детьми, и строка статуса липла к первой карточке. */}
      <div style={{ color: "var(--tgui--hint_color)", fontSize: "var(--app-text-meta)", marginBottom: 8 }}>
        Собирает {order.creatorName} · {status} · ответили {order.respondedCount} из {order.recipientCount}
      </div>
      {/* Наверху, а не под кнопками управления: отказ тапа по блюду меню
          (например, «Приём закрыт.» — гонка с закрытием) должен быть виден
          сразу, а не после прокрутки всех карточек вниз. */}
      {error && <div role="alert" style={{ color: "var(--tgui--destructive_text_color)", fontSize: "var(--app-text-meta)" }}>{error}</div>}
      {order.note && <div style={{ fontSize: "var(--app-text-meta)", overflowWrap: "anywhere" }}>{order.note}</div>}
      {order.payHint && <div style={{ fontSize: "var(--app-text-meta)", overflowWrap: "anywhere" }}>{payHintLine(order.payHint)}</div>}

      <Group>
        <Card>
          <div style={{ fontWeight: 600 }}>Твой заказ</div>
          {order.myItems.length === 0 && <div style={{ color: "var(--app-quiet-text)", fontSize: "var(--app-text-meta)" }}>{myOrderEmptyText(order.declined)}</div>}
          {order.myItems.map((item) => (
            <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{itemLines([item])[0]}</span>
              {order.open && (
                <>
                  <ActionButton compact aria-label={`Меньше: ${item.name}`} disabled={busy || item.qty <= 1} onClick={() => run(() => apiClient.setOrderItemQty(order.id, item.id, item.qty - 1))}>−</ActionButton>
                  <ActionButton compact aria-label={`Больше: ${item.name}`} disabled={busy || item.qty >= FOOD_QTY_MAX} onClick={() => run(() => apiClient.setOrderItemQty(order.id, item.id, item.qty + 1))}>+</ActionButton>
                  <ActionButton compact kind="quiet" danger aria-label={`Убрать: ${item.name}`} disabled={busy} onClick={() => run(() => apiClient.removeOrderItem(order.id, item.id))}>✕</ActionButton>
                </>
              )}
            </div>
          ))}
          {order.myTotal > 0 && <div style={{ fontWeight: 600 }}>Итого: {formatMoney(order.myTotal)}</div>}
          {pay.oweLine && <div>{pay.oweLine}</div>}
          {/* Отметка — не тумблер: «Ты отметился ✓» снимала «сдал» одним тапом, и промах
              пальцем молча стирал его. Снять — отдельно и с подтверждением, как в боте. */}
          {pay.mark === "can-mark" && (
            <ActionButton compact disabled={busy}
              onClick={() => run(() => apiClient.setOrderPaid(order.id, true))}>
              💸 Я сдал
            </ActionButton>
          )}
          {pay.mark === "marked" && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span>{FOOD_PAID_MARKED}</span>
              <ConfirmButton label="Снять отметку" question={FOOD_UNMARK_QUESTION} confirmLabel="Снять" mode="plain"
                onConfirm={() => run(() => apiClient.setOrderPaid(order.id, false))} disabled={busy} />
            </div>
          )}
        </Card>

        {order.open && order.menu.length > 0 && (
          <Card>
            <div style={{ fontWeight: 600 }}>Меню</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {order.menu.map((m) => (
                <ActionButton key={m.id} compact disabled={busy}
                  onClick={() => run(() => apiClient.addOrderItem(order.id, { menuItemId: m.id }))}>{menuItemLabel(m)}</ActionButton>
              ))}
            </div>
          </Card>
        )}

        {order.open && order.allowCustom && (
          <Card>
            <div style={{ fontWeight: 600 }}>Своё блюдо</div>
            <div style={{ display: "flex", gap: 6, alignItems: "flex-end" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Input name="custom-name" placeholder="Что" maxLength={FOOD_TEXT_MAX} value={customName} onChange={(e) => setCustomName(e.target.value)} disabled={busy} />
              </div>
              <div style={{ width: 90, flex: "none" }}>
                <Input name="custom-price" placeholder="₽" inputMode="numeric" value={customPrice}
                  onChange={(e) => setCustomPrice(priceDigits(e.target.value))} disabled={busy} />
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <ActionButton compact kind="primary" disabled={busy || !customName.trim() || !customPrice}
                onClick={() => run(async () => {
                  const next = await apiClient.addOrderItem(order.id, { name: customName.trim(), price: Number(customPrice) });
                  setCustomName(""); setCustomPrice("");
                  return next;
                })}>Добавить</ActionButton>
            </div>
          </Card>
        )}

        {/* Вне блока «Своё блюдо»: отказаться должно быть можно всегда, пока приём открыт
            (сервер транзакционно снимает уже добавленные позиции и ставит отказ). */}
        {order.open && !order.declined && (
          <ActionButton compact kind="quiet" disabled={busy} onClick={() => run(() => apiClient.declineOrder(order.id))}>🙅 Не буду</ActionButton>
        )}

        {order.people && (
          <Card>
            <div style={{ fontWeight: 600 }}>Что заказать</div>
            {orderDishLines(order.dishes).map((line, i) => <div key={i}>{line}</div>)}
            <div style={{ fontWeight: 600, marginTop: 6 }}>Кто что</div>
            {order.people.map((p) => (
              <div key={p.employeeId}>
                {/* white-space: pre-wrap — двухпробельный отступ позиций под именем иначе схлопнется. */}
                {orderPersonBlock(p).map((line, i) => <div key={i} data-person-line style={{ whiteSpace: "pre-wrap" }}>{line}</div>)}
              </div>
            ))}
            <div style={{ fontWeight: 600 }}>Итого: {formatMoney(order.total)}</div>
          </Card>
        )}

        {order.closed && order.payment.rows && order.payment.total > 0 && (
          <Card>
            <div style={{ fontWeight: 600 }}>Кто сдал · {order.payment.paidCount} из {order.payment.total}</div>
            {order.payment.rows.map((r) => (
              <div key={r.employeeId} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <CheckRow
                    checked={r.paid}
                    disabled={busy}
                    label={`${r.displayName}${r.markedByAdmin ? FOOD_CASH_MARK : ""}`}
                    onChange={(next) => run(() => apiClient.setOrderPaymentFor(order.id, r.employeeId, next))}
                  />
                </div>
                <span style={{ flex: "none", fontWeight: 600 }}>{formatMoney(r.amount)}</span>
              </div>
            ))}
            {order.payment.paidCount < order.payment.total && (
              <ActionButton compact disabled={busy} onClick={() => runRemind(order.id)}>⏰ Напомнить не сдавшим</ActionButton>
            )}
            {remindResult && <div style={{ fontSize: "var(--app-text-meta)", color: "var(--tgui--hint_color)" }}>{remindResult}</div>}
          </Card>
        )}
      </Group>

      {order.canManage && order.open && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: "8px 0" }}>
          <ConfirmButton label="Закрыть приём" question={closeOrderQuestion(order)} confirmLabel="Закрыть"
            onConfirm={() => run(() => apiClient.closeOrder(order.id))} disabled={busy} />
          <ConfirmButton danger label="Отменить заказ" question={cancelOrderQuestion(order)} confirmLabel="Отменить"
            onConfirm={() => run(() => apiClient.cancelOrder(order.id))} disabled={busy} />
        </div>
      )}
    </div>
  );
}
