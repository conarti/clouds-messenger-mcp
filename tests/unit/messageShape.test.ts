/**
 * Единая форма сообщения и ПРЕДПОСЫЛКА адресации: `message_id` это `sync_id`, то есть UUID.
 *
 * Проверка «не число» стоит здесь не ради типа. Курсор истории и точечное чтение
 * адресуются этим значением, и стоит принять его за метку времени, как появляется
 * соблазн подвинуть границу на единицу, а это порча адреса, а не сдвиг границы.
 */
import { describe, expect, it } from 'vitest';
import { normalizeChat } from '../../src/protocol/chatShape.js';
import { enrichMessage } from '../../src/protocol/enrichMessage.js';
import {
  REPLY_PREVIEW_MAX_LENGTH,
  UUID_PATTERN,
  normalizeEvent,
} from '../../src/protocol/messageShape.js';
import {
  makeInnerImage,
  makeInnerLink,
  makeInnerText,
  makeRawChat,
  makeReply,
  MY_HUID,
  PEER_HUID,
  POLYGON_CHAT_ID,
} from '../helpers/readFixtures.js';

const SYNC_ID = '9d3a1f4c-2b6e-4a70-9f01-53c0d1e2a7b4';
const MESSAGE_TEXT = 'синтетический текст пробы';

function rawEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sync_id: SYNC_ID,
    group_chat_id: POLYGON_CHAT_ID,
    event_type: 'message_new',
    inserted_at: '2026-09-08T07:14:30.370000Z',
    sender: MY_HUID,
    read_by: [],
    ...overrides,
  };
}

describe('предпосылка: адрес сообщения это UUID', () => {
  it('message_id равен sync_id и удовлетворяет образцу UUID', () => {
    const message = normalizeEvent(rawEvent());

    expect(message?.message_id).toBe(SYNC_ID);
    expect(message?.message_id).toMatch(UUID_PATTERN);
    expect(Number.isNaN(Number(message?.message_id))).toBe(true);
  });

  it('событие без адреса наружу не отдаётся', () => {
    expect(normalizeEvent({ group_chat_id: POLYGON_CHAT_ID })).toBeUndefined();
    expect(normalizeEvent({ sync_id: SYNC_ID })).toBeUndefined();
  });
});

describe('текстовое сообщение', () => {
  const inner = makeInnerText({
    msgId: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f81',
    from: MY_HUID,
    timestamp: '2026-09-08T07:14:29.000Z',
    groupChatId: POLYGON_CHAT_ID,
    body: MESSAGE_TEXT,
  });

  it('берёт текст из body, автора и метку из внутреннего события', () => {
    const message = normalizeEvent(rawEvent(), { inner });

    expect(message?.text).toBe(MESSAGE_TEXT);
    expect(message?.type).toBe('text');
    expect(message?.event_type).toBe('message_new');
    expect(message?.from).toBe(MY_HUID);
    expect(message?.timestamp).toBe('2026-09-08T07:14:29.000Z');
  });

  it('текст лежит ровно в одном поле и никуда не продублирован', () => {
    const message = normalizeEvent(rawEvent(), { inner });
    const carrying = Object.entries(message ?? {}).filter(([, value]) =>
      JSON.stringify(value).includes(MESSAGE_TEXT),
    );

    expect(carrying.map(([key]) => key)).toEqual(['text']);
  });

  it('без внутреннего события текста нет, а автор и метка берутся из внешнего', () => {
    const message = normalizeEvent(rawEvent());

    expect(message?.text).toBeUndefined();
    expect(message?.type).toBeUndefined();
    expect(message?.from).toBe(MY_HUID);
    expect(message?.timestamp).toBe('2026-09-08T07:14:30.370Z');
  });
});

describe('сообщение со ссылкой', () => {
  const inner = makeInnerLink({
    msgId: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f83',
    from: MY_HUID,
    timestamp: '2026-09-08T07:16:00.000Z',
    groupChatId: POLYGON_CHAT_ID,
    body: MESSAGE_TEXT,
    url: 'https://example.test/страница',
  });

  /*
   * Предпосылка живой пробы: у события со ссылкой текст лежит там же, где у текстового.
   * Отбор текста по типу события оставлял такие сообщения пустыми, и заметно это было
   * только на живой переписке.
   */
  it('текст берётся из body, хотя тип события не text', () => {
    const message = normalizeEvent(rawEvent(), { inner });

    expect(message?.type).toBe('link');
    expect(message?.text).toBe(MESSAGE_TEXT);
  });

  it('адрес ссылки уезжает отдельным полем, а не подмешивается в текст', () => {
    const message = normalizeEvent(rawEvent(), { inner });

    expect(message?.link).toEqual({ url: 'https://example.test/страница' });
    expect(message?.text).not.toContain('https://example.test');
  });

  it('у текстового события поля ссылки нет вовсе', () => {
    const message = normalizeEvent(rawEvent(), {
      inner: makeInnerText({
        msgId: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f84',
        from: MY_HUID,
        timestamp: '2026-09-08T07:16:30.000Z',
        groupChatId: POLYGON_CHAT_ID,
        body: MESSAGE_TEXT,
      }),
    });

    expect(Object.keys(message ?? {})).not.toContain('link');
  });
});

describe('упоминания', () => {
  const MENTION_ID = 'a1b2c3d4-0000-4000-8000-000000000001';

  function withMention(body: string): Record<string, unknown> {
    return makeInnerText({
      msgId: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f85',
      from: MY_HUID,
      timestamp: '2026-09-08T07:17:00.000Z',
      groupChatId: POLYGON_CHAT_ID,
      body,
      mentions: [{ mentionId: MENTION_ID, huid: PEER_HUID, name: 'Тестов Тест Тестович' }],
    });
  }

  /* Предпосылка живой пробы: в теле стоит плейсхолдер, а имя лежит рядом в mention_data */
  it('плейсхолдер в тексте заменяется именем из того же события', () => {
    const message = normalizeEvent(rawEvent(), {
      inner: withMention(`@{mention:${MENTION_ID}} посмотри, пожалуйста`),
    });

    expect(message?.text).toBe('@Тестов Тест Тестович посмотри, пожалуйста');
  });

  it('упомянутые адресаты уезжают списком адресов и имён', () => {
    const message = normalizeEvent(rawEvent(), { inner: withMention('привет') });

    expect(message?.mentions).toEqual([{ huid: PEER_HUID, name: 'Тестов Тест Тестович' }]);
  });

  it('без упоминаний поля нет вовсе, а не пустого массива', () => {
    const message = normalizeEvent(rawEvent(), {
      inner: makeInnerText({
        msgId: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f86',
        from: MY_HUID,
        timestamp: '2026-09-08T07:17:30.000Z',
        groupChatId: POLYGON_CHAT_ID,
        body: MESSAGE_TEXT,
      }),
    });

    expect(Object.keys(message ?? {})).not.toContain('mentions');
  });

  /* Незнакомый идентификатор остаётся как есть: подставить туда имя значило бы его выдумать */
  it('плейсхолдер без своего упоминания не подменяется наугад', () => {
    const message = normalizeEvent(rawEvent(), {
      inner: withMention('@{mention:00000000-0000-4000-8000-00000000dead} привет'),
    });

    expect(message?.text).toBe('@{mention:00000000-0000-4000-8000-00000000dead} привет');
  });

  it('упоминание без адресата называет текст, но в список адресатов не попадает', () => {
    const message = normalizeEvent(rawEvent(), {
      inner: makeInnerText({
        msgId: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f87',
        from: MY_HUID,
        timestamp: '2026-09-08T07:18:00.000Z',
        groupChatId: POLYGON_CHAT_ID,
        body: `@{mention:${MENTION_ID}} общий вопрос`,
        mentions: [{ mentionId: MENTION_ID, name: 'Дежурка', mentionType: 'all' }],
      }),
    });

    expect(message?.text).toBe('@Дежурка общий вопрос');
    expect(Object.keys(message ?? {})).not.toContain('mentions');
  });
});

describe('вложение', () => {
  it('файловое событие даёт реф вложения без байтов превью', () => {
    const inner = makeInnerImage({
      msgId: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f82',
      from: MY_HUID,
      timestamp: '2026-09-08T07:15:00.000Z',
      groupChatId: POLYGON_CHAT_ID,
      fileId: 'c0ffee00-0000-4000-8000-000000000001',
      fileName: 'снимок.png',
    });

    const message = normalizeEvent(rawEvent(), { inner });
    const attachment = message?.attachments?.[0];

    expect(message?.type).toBe('image');
    expect(message?.text).toBeUndefined();
    expect(attachment?.file_id).toBe('c0ffee00-0000-4000-8000-000000000001');
    expect(attachment?.file_name).toBe('снимок.png');
    expect(attachment?.file_size).toBe(155380);
    expect(attachment?.file_mime_type).toBe('image/png');
    expect(attachment?.chunk_size).toBe(2097152);
    expect(attachment?.has_preview).toBe(true);
    expect(JSON.stringify(attachment)).not.toContain('синтетическое превью');
  });
});

describe('реакции и прочтения', () => {
  it('разбирает компактную строку счётчиков и отмечает свои', () => {
    const message = normalizeEvent(
      rawEvent({
        meta: {
          activities: {
            reaction_counters: '✅:1,👍:3',
            user_reactions: { emoji: ['👍'], votes: [] },
          },
        },
      }),
    );

    expect(message?.reactions).toEqual([
      { emoji: '✅', count: 1, mine: false },
      { emoji: '👍', count: 3, mine: true },
    ]);
  });

  it('считает прочтения по длине списка, а пустой список это ноль, а не отсутствие', () => {
    expect(normalizeEvent(rawEvent())?.read_by_count).toBe(0);
    expect(normalizeEvent(rawEvent({ read_by: [{ user_huid: 'a' }, { user_huid: 'b' }] }))?.read_by_count).toBe(2);
  });

  it('без активностей поля реакций нет вовсе, а не пустого массива', () => {
    expect(normalizeEvent(rawEvent())?.reactions).toBeUndefined();
  });
});

describe('нерасшифрованное событие', () => {
  it('остаётся в выдаче с пометкой отказа и сохраняет адрес', () => {
    const message = normalizeEvent(rawEvent(), { error: '[client] decrypt: тело не открылось' });

    expect(message?.message_id).toBe(SYNC_ID);
    expect(message?.decrypt_error).toBe('[client] decrypt: тело не открылось');
    expect(message?.text).toBeUndefined();
  });
});

describe('обогащение сообщения контекстом чата', () => {
  it('только ДОБАВЛЯЕТ ключи: база сообщения остаётся целой до последнего значения', () => {
    const base = normalizeEvent(rawEvent(), {
      inner: makeInnerText({
        msgId: SYNC_ID,
        from: MY_HUID,
        timestamp: '2026-09-08T07:14:29.000Z',
        groupChatId: POLYGON_CHAT_ID,
        body: MESSAGE_TEXT,
      }),
    });
    const chat = normalizeChat(makeRawChat({ chatId: POLYGON_CHAT_ID, name: 'Избранное', chatType: 'notes' }));
    expect(base).toBeDefined();
    expect(chat).toBeDefined();

    const enriched = enrichMessage(base!, chat!);

    for (const [key, value] of Object.entries(base!)) {
      expect(enriched).toHaveProperty(key);
      expect(enriched[key as keyof typeof enriched]).toEqual(value);
    }
    expect(enriched.chat_name).toBe('Избранное');
    expect(enriched.chat_kind).toBe('notes');
    expect(enriched.is_self_chat).toBe(true);
  });
});

describe('стартовое сообщение треда', () => {
  it('meta.thread_started:true даёт thread с адресом, равным message_id', () => {
    const message = normalizeEvent(rawEvent({ meta: { activities: {}, thread_started: true } }));

    expect(message?.thread).toEqual({ thread_id: SYNC_ID });
  });

  it('без признака поля thread нет вовсе', () => {
    const plain = normalizeEvent(rawEvent({ meta: { activities: {} } }));
    const withoutMeta = normalizeEvent(rawEvent());

    expect(Object.keys(plain ?? {})).not.toContain('thread');
    expect(Object.keys(withoutMeta ?? {})).not.toContain('thread');
  });
});

describe('связь ответа', () => {
  const QUOTED_ID = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const quote = {
    syncId: QUOTED_ID,
    from: PEER_HUID,
    body: 'исходный вопрос',
    sourceName: 'Синтетический Автор',
    groupChatId: POLYGON_CHAT_ID,
  };

  function innerWith(reply: unknown): Record<string, unknown> {
    return {
      ...makeInnerText({
        msgId: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f81',
        from: MY_HUID,
        timestamp: '2026-09-08T07:14:29.000Z',
        groupChatId: POLYGON_CHAT_ID,
        body: MESSAGE_TEXT,
      }),
      reply,
    };
  }

  it('reply внутреннего события даёт reply_to с адресом, автором, именем и началом цитаты', () => {
    const message = normalizeEvent(rawEvent(), { inner: innerWith(makeReply(quote)) });

    expect(message?.reply_to).toEqual({
      message_id: QUOTED_ID,
      from: PEER_HUID,
      from_name: 'Синтетический Автор',
      text_preview: 'исходный вопрос',
    });
  });

  it('длинная цитата обрезается, а упоминания в ней подставляются именами', () => {
    const reply = makeReply({ ...quote, body: `@{mention:m1} ${'а'.repeat(500)}` });
    const quoted = reply['payload'] as Record<string, unknown>;
    quoted['mentions'] = [
      { mention_type: 'user', mention_id: 'm1', mention_data: { conn_type: 'cts', user_huid: PEER_HUID, name: 'Коллега' } },
    ];
    const preview = normalizeEvent(rawEvent(), { inner: innerWith(reply) })?.reply_to?.text_preview;

    expect(preview?.startsWith('@Коллега ')).toBe(true);
    expect(preview).toHaveLength(REPLY_PREVIEW_MAX_LENGTH);
    expect(preview?.endsWith('…')).toBe(true);
  });

  it('без reply ключа reply_to нет вовсе', () => {
    const inner = makeInnerText({
      msgId: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f81',
      from: MY_HUID,
      timestamp: '2026-09-08T07:14:29.000Z',
      groupChatId: POLYGON_CHAT_ID,
      body: MESSAGE_TEXT,
    });

    expect(Object.keys(normalizeEvent(rawEvent(), { inner }) ?? {})).not.toContain('reply_to');
  });

  it('битая и незнакомая форма связи не порождает ключ', () => {
    const broken = [
      'строка вместо объекта',
      [makeReply(quote)],
      { payload: { body: 'без адреса' } },
      { ...makeReply(quote), sync_id: 42 },
      { ...makeReply(quote), sync_id: 'не-uuid' },
    ];
    for (const reply of broken) {
      const message = normalizeEvent(rawEvent(), { inner: innerWith(reply) });
      expect(Object.keys(message ?? {})).not.toContain('reply_to');
    }
  });

  it('цитата без автора, имени и текста даёт только адрес', () => {
    const message = normalizeEvent(rawEvent(), {
      inner: innerWith({ sync_id: QUOTED_ID, payload: 'не объект', source_name: '' }),
    });

    expect(message?.reply_to).toEqual({ message_id: QUOTED_ID });
  });
});

describe('событие бота BotX (app_event / bot_notification)', () => {
  function rawAppEvent(eventSubType = 'bot_notification'): Record<string, unknown> {
    return {
      sync_id: '5b2c8e10-7d44-4c1a-8f9b-2a6e0c3d5f90',
      group_chat_id: POLYGON_CHAT_ID,
      event_type: 'app_event',
      inserted_at: '2026-09-08T07:20:00.000000Z',
      sender: PEER_HUID,
      read_by: [],
      payload: {
        event: 'синтетический-шифротекст',
        event_type: eventSubType,
        meta: {},
      },
    };
  }

  it('берёт текст из body, тип из payload.event_type, автора и время из внешнего события', () => {
    const message = normalizeEvent(rawAppEvent(), {
      inner: {
        status: 'ok',
        body: 'Заявка создана',
        link: null,
        reply: null,
        files: [],
        mentions: [],
      },
    });

    expect(message?.event_type).toBe('app_event');
    expect(message?.type).toBe('bot_notification');
    expect(message?.text).toBe('Заявка создана');
    expect(message?.from).toBe(PEER_HUID);
    expect(message?.timestamp).toBe('2026-09-08T07:20:00.000Z');
    expect(Object.keys(message ?? {})).not.toContain('link');
  });

  it('извлекает ссылку из inner.link.url, если бот прислал карточку со ссылкой', () => {
    const message = normalizeEvent(rawAppEvent(), {
      inner: {
        status: 'ok',
        body: 'Открыть обращение',
        link: {
          url: 'https://example.test/tickets/42',
          url_title: 'Бот поддержки',
          url_text: 'Описание',
        },
      },
    });

    expect(message?.link).toEqual({ url: 'https://example.test/tickets/42' });
  });

  it('без расшифровки тип не подставляется из внешнего payload, а decrypt_error сохраняется', () => {
    const message = normalizeEvent(rawAppEvent(), {
      error: '[client] decrypt: отказ',
    });

    expect(message?.event_type).toBe('app_event');
    expect(message?.type).toBeUndefined();
    expect(message?.text).toBeUndefined();
    expect(message?.decrypt_error).toBe('[client] decrypt: отказ');
  });
});
