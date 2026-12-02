/**
 * Единая форма сообщения: одна на все инструменты чтения.
 *
 * АДРЕС СООБЩЕНИЯ ЭТО `sync_id`, И ЭТО UUID. Не число, не метка времени, не `msg_id`
 * внутреннего события. `sync_id` живёт во внешнем событии, им же адресуется курсор
 * истории и точечное чтение, поэтому именно он уходит наружу как `message_id`. Метка
 * времени в Клаудс арифметическим курсором не является, и любая правка адреса на единицу,
 * уместная на микросекундных метках Яндекса, здесь была бы порчей UUID.
 *
 * ТЕКСТ БЕРЁТСЯ ИЗ `body`, А НЕ ИЗ ТИПА СОБЫТИЯ. Сообщение со ссылкой это отдельный
 * внутренний тип с теми же полями, что у текстового, и текст у него лежит там же. Отбор по
 * типу оставлял такие сообщения вообще без текста, поэтому решает наличие поля, а не имя типа.
 *
 * СОБЫТИЕ НЕ ИСЧЕЗАЕТ ИЗ-ЗА НЕРАСШИФРОВКИ. Нечитаемое тело даёт `decrypt_error`, а не
 * пропуск: дыра в переписке читается вызывающим как факт, которого не было.
 */
import { asObject, stringOr } from '../util/json.js';
import { parseIso } from '../util/timestamps.js';
import { extractAttachments, type Attachment } from './attachments.js';
import { extractReactions, type Reaction } from './reactions.js';

/**
 * Идентификаторы этого протокола это UUID: и адрес чата (`group_chat_id`), и адрес
 * сообщения (`sync_id`). Один образец на оба, потому что различать их формой нечем, а две
 * копии одного выражения разъедутся при первой же правке.
 */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ссылка сообщения: только адрес; предпросмотр ссылки сервер отдаёт отдельным файлом */
export interface MessageLink {
  url: string;
}

/** Упомянутый человек: адрес и имя, которым его назвал отправитель */
export interface Mention {
  huid: string;
  name: string;
}

/**
 * Тред, начатый от сообщения. Адрес треда равен адресу самого сообщения (`sync_id`), а
 * число ответов досчитывается отдельным шагом (см. `attachReplyCounts`) и может отсутствовать,
 * если сервер его не отдал.
 */
export interface MessageThread {
  thread_id: string;
  replies_count?: number;
}

/**
 * Связь ответа: на какое сообщение отвечает это. Берётся из `reply` ВНУТРЕННЕГО события
 * (снято живой пробой R1): адрес цитируемого, его автор и начало цитаты.
 */
export interface ReplyRef {
  message_id: string;
  /** huid автора цитируемого сообщения */
  from?: string;
  /** Имя автора цитаты в том виде, в каком его записал отправитель ответа */
  from_name?: string;
  /** Начало текста цитаты: полный текст читается через get_message по message_id */
  text_preview?: string;
}

/** Потолок длины цитаты в выдаче вместе с многоточием: цитата служит опознанию, а не повтору */
export const REPLY_PREVIEW_MAX_LENGTH = 200;

/**
 * Признак стартового сообщения треда во ВНЕШНЕМ (нешифрованном) `meta`. Живьём ключ либо
 * `true`, либо отсутствует; счётчика ответов рядом нет.
 */
const THREAD_STARTED_FIELD = 'thread_started';

/** `type` внутреннего события со ссылкой: текст в `body`, адрес в `payload.url` */
const LINK_EVENT_TYPE = 'link';

/**
 * Плейсхолдер упоминания в тексте: `@{mention:<идентификатор>}`. Идентификатор ищется в
 * `mentions` того же события, поэтому образец захватывает его целиком до закрывающей скобки.
 */
const MENTION_PLACEHOLDER = /@\{mention:([^}]+)\}/g;

export interface Message {
  /** `sync_id` внешнего события: UUID, им же адресуются курсор и точечное чтение */
  message_id: string;
  chat_id: string;
  from?: string;
  /**
   * ISO-метка. Отсутствует, если её нет ни во внутреннем событии, ни во внешнем: выдуманное
   * время хуже отсутствующего, потому что по нему отфильтруют и отсортируют.
   */
  timestamp?: string;
  /** Тип ВНЕШНЕГО события (`message_new` и родня) */
  event_type: string;
  /** Тип ВНУТРЕННЕГО события (`text`, `image`, `file`): есть только у расшифрованного */
  type?: string;
  text?: string;
  /** Ссылка события типа `link`: сам адрес, текст сообщения при этом лежит в `text` */
  link?: MessageLink;
  /** Упомянутые люди: есть, только если событие несёт упоминания */
  mentions?: Mention[];
  attachments?: Attachment[];
  reactions?: Reaction[];
  read_by_count?: number;
  /** Есть, только если от сообщения начат тред */
  thread?: MessageThread;
  /** Есть, только если сообщение это ответ на другое */
  reply_to?: ReplyRef;
  /** Текст отказа расшифровки с тегом слоя; сообщение при этом остаётся в выдаче */
  decrypt_error?: string;
}

/** Разобранное внутреннее событие вместе с отказом, если расшифровка не удалась */
export interface DecryptedPart {
  inner?: Record<string, unknown>;
  error?: string;
}

function isoOrAbsent(value: unknown): string | undefined {
  const raw = stringOr(value);
  if (raw === undefined) {
    return undefined;
  }
  try {
    return parseIso(raw).toISOString();
  } catch {
    return undefined;
  }
}

/** Разобранные упоминания: имена для подстановки в текст и сами адресаты для выдачи */
interface ParsedMentions {
  names: Map<string, string>;
  people: Mention[];
}

/**
 * Упоминания внутреннего события.
 *
 * Имя и адрес берутся из `mention_data`, а ключом подстановки служит `mention_id`: именно
 * он стоит в тексте. Упоминание без адреса (например, упоминание всего чата) в список
 * адресатов не попадает, но именем в тексте подставляется: текст обязан читаться целиком.
 */
function parseMentions(inner: Record<string, unknown> | undefined): ParsedMentions {
  const names = new Map<string, string>();
  const people: Mention[] = [];
  const raw = inner?.['mentions'];
  if (!Array.isArray(raw)) {
    return { names, people };
  }
  for (const entry of raw) {
    const mention = asObject(entry);
    const data = asObject(mention?.['mention_data']);
    const name = stringOr(data?.['name']);
    if (name === undefined) {
      continue;
    }
    const mentionId = stringOr(mention?.['mention_id']);
    if (mentionId !== undefined) {
      names.set(mentionId, name);
    }
    const huid = stringOr(data?.['user_huid']);
    if (huid !== undefined) {
      people.push({ huid, name });
    }
  }
  return { names, people };
}

/**
 * Подставляет имена в плейсхолдеры упоминаний.
 *
 * Незнакомый идентификатор остаётся плейсхолдером КАК ЕСТЬ: имени у него нет, а подставить
 * туда что-нибудь значило бы придумать адресата, которого в событии не было.
 */
function applyMentions(text: string, names: ReadonlyMap<string, string>): string {
  return text.replace(MENTION_PLACEHOLDER, (placeholder, mentionId: string) => {
    const name = names.get(mentionId);
    return name === undefined ? placeholder : `@${name}`;
  });
}

/**
 * Адрес ссылки: у `message_new` типа `link` он лежит в `inner.payload.url`, а у
 * расшифрованного `app_event` (`bot_notification`) лежит в `inner.link.url`.
 */
function linkOf(
  inner: Record<string, unknown> | undefined,
  innerType: string | undefined,
): MessageLink | undefined {
  const url =
    innerType === LINK_EVENT_TYPE
      ? stringOr(asObject(inner?.['payload'])?.['url'])
      : stringOr(asObject(inner?.['link'])?.['url']);
  return url === undefined ? undefined : { url };
}

function previewOf(text: string): string {
  return text.length <= REPLY_PREVIEW_MAX_LENGTH
    ? text
    : `${text.slice(0, REPLY_PREVIEW_MAX_LENGTH - 1)}…`;
}

/**
 * Связь ответа из `inner.reply`. Без адреса в форме UUID связи нет: незнакомая форма
 * означает отсутствие ключа, а не выдуманную ссылку на сообщение, которого может не быть.
 */
function replyOf(inner: Record<string, unknown> | undefined): ReplyRef | undefined {
  const reply = asObject(inner?.['reply']);
  const messageId = stringOr(reply?.['sync_id']);
  if (reply === undefined || messageId === undefined || !UUID_PATTERN.test(messageId)) {
    return undefined;
  }
  const quoted = asObject(reply['payload']);
  const from = stringOr(quoted?.['from']);
  const fromName = stringOr(reply['source_name']);
  const body = stringOr(quoted?.['body']);
  const text = body === undefined ? undefined : applyMentions(body, parseMentions(quoted).names);
  return {
    message_id: messageId,
    ...(from !== undefined ? { from } : {}),
    ...(fromName !== undefined ? { from_name: fromName } : {}),
    ...(text !== undefined ? { text_preview: previewOf(text) } : {}),
  };
}

/**
 * Внешнее событие плюс расшифрованное внутреннее в единую форму.
 *
 * `undefined` означает событие без `sync_id` либо без `group_chat_id`: адресовать его
 * нечем, а выдавать сообщение с выдуманным адресом наружу нельзя, потому что по этому
 * адресу вызывающий пойдёт читать контекст и получит чужое.
 */
export function normalizeEvent(rawEvent: unknown, decrypted?: DecryptedPart): Message | undefined {
  const event = asObject(rawEvent);
  const messageId = stringOr(event?.['sync_id']);
  const chatId = stringOr(event?.['group_chat_id']);
  if (event === undefined || messageId === undefined || chatId === undefined) {
    return undefined;
  }

  const inner = decrypted?.inner;
  const from = stringOr(inner?.['from']) ?? stringOr(event['sender']);
  const timestamp = isoOrAbsent(inner?.['timestamp']) ?? isoOrAbsent(event['inserted_at']);
  const innerType =
    inner === undefined
      ? undefined
      : (stringOr(inner['type']) ?? stringOr(asObject(event['payload'])?.['event_type']));
  /*
   * Текст живёт в `body` у ЛЮБОГО события, которое его несёт: живьём это `text`, `link` и
   * `bot_notification`, а у файловых событий поля `body` просто нет, и сверять тип отдельно
   * незачем. Сверка по типу как раз и стоила сообщениям со ссылкой их текста: тип был не
   * тот, текст был на месте.
   */
  const mentions = parseMentions(inner);
  const rawText = stringOr(inner?.['body']);
  const text = rawText === undefined ? undefined : applyMentions(rawText, mentions.names);
  const link = linkOf(inner, innerType);
  /* Вложения и реакции разбираются своими модулями: их же читают инструменты напрямую */
  const attachments = extractAttachments(inner);
  const reactions = extractReactions(event);
  const readBy = event['read_by'];
  const readByCount = Array.isArray(readBy) ? readBy.length : undefined;
  const threadStarted = asObject(event['meta'])?.[THREAD_STARTED_FIELD] === true;
  const replyTo = replyOf(inner);

  return {
    message_id: messageId,
    chat_id: chatId,
    ...(from !== undefined ? { from } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
    event_type: stringOr(event['event_type']) ?? 'unknown',
    ...(innerType !== undefined ? { type: innerType } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(link !== undefined ? { link } : {}),
    ...(mentions.people.length > 0 ? { mentions: mentions.people } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(reactions.length > 0 ? { reactions } : {}),
    ...(readByCount !== undefined ? { read_by_count: readByCount } : {}),
    ...(threadStarted ? { thread: { thread_id: messageId } } : {}),
    ...(replyTo !== undefined ? { reply_to: replyTo } : {}),
    ...(decrypted?.error !== undefined ? { decrypt_error: decrypted.error } : {}),
  };
}
