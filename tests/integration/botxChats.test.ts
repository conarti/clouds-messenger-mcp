/**
 * Чаты с ботами BotX и события `app_event` от кадра до выдачи MCP.
 *
 * Проверяет два связанных свойства:
 * 1. В `app_event` (`bot_notification`) шифротекст лежит в `event.payload.event` внутри
 *    объекта-обёртки `{ event, event_type, meta }`, а не строкой прямо в `event.payload`;
 *    расшифровка проходит через настоящее крипто libsodium без потери текста, ссылки и цитаты.
 * 2. Чаты вида `botx` приходят с сервера под техническими заглушками (`botx personal chat`,
 *    `Personal chat <huid>`), а реальное имя бота берётся из справки о профилях тем же
 *    батчем, что и имена собеседников, при этом боты находятся через `search` в `chats`
 *    и адресуются по имени в `get_history`, но не попадают в контакты людей (`users`).
 */
import sodium from 'libsodium-wrappers-sumo';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { GetHistoryResult } from '../../src/mcp/tools/getHistory.js';
import type { GetMessageResult } from '../../src/mcp/tools/getMessage.js';
import type { ListChatsResult } from '../../src/mcp/tools/listChats.js';
import type { SearchResult } from '../../src/mcp/tools/search.js';
import { EVENT_INFO_EVENT } from '../../src/protocol/eventInfo.js';
import { EVENTS_HISTORY_EVENT } from '../../src/protocol/history.js';
import { encryptInnerEvent, makeKeyRing, type KeyRing } from '../helpers/cryptoFixtures.js';
import {
  makeHistoryEvent,
  makeInnerText,
  makeRawChat,
  MY_HUID,
  NAMELESS_PEER_HUID,
  PEER_HUID,
  syncId,
  type ProfileFixture,
} from '../helpers/readFixtures.js';
import { startToolServer, type ToolServer } from '../helpers/toolServer.js';

const BOT_CHAT_ID = '11111111-2222-4333-8444-555555555555';
const NAMELESS_BOT_CHAT_ID = '22222222-3333-4444-8555-666666666666';
const BOT_HUID = '33333333-4444-4555-8666-777777777777';

const PROFILES: ProfileFixture[] = [
  { huid: BOT_HUID, name: 'Бот поддержки' },
  { huid: PEER_HUID, name: 'Тестов Тест Тестович', department: 'Отдел проб' },
];

const CHATS = [
  makeRawChat({
    chatId: BOT_CHAT_ID,
    name: `Personal chat ${MY_HUID}`,
    chatType: 'botx',
    memberHuids: [MY_HUID, BOT_HUID],
    updatedAt: '2026-09-08T07:05:00.000000Z',
  }),
  makeRawChat({
    chatId: NAMELESS_BOT_CHAT_ID,
    name: 'botx personal chat',
    chatType: 'botx',
    memberHuids: [MY_HUID, NAMELESS_PEER_HUID],
    updatedAt: '2026-09-08T07:04:00.000000Z',
  }),
];

let ring: KeyRing;
let server: ToolServer;
let historyEvents: Record<string, unknown>[];

async function makeBotAppEvent(input: {
  syncId: string;
  insertedAt: string;
  inner: Record<string, unknown>;
  subType?: string;
}): Promise<Record<string, unknown>> {
  const encrypted = await encryptInnerEvent({
    innerEvent: input.inner,
    groupChatId: BOT_CHAT_ID,
    syncId: input.syncId,
    senderKeyId: ring.sender.keyId,
    senderPrivateKey: ring.sender.privateKey,
    recipient: ring.recipients[0],
  });

  return {
    ...encrypted.event,
    event_type: 'app_event',
    inserted_at: input.insertedAt,
    sender: BOT_HUID,
    read_by: [],
    payload: {
      event: encrypted.event.payload,
      event_type: input.subType ?? 'bot_notification',
      meta: {},
    },
  };
}

async function buildHistory(): Promise<Record<string, unknown>[]> {
  return [
    await makeHistoryEvent({
      groupChatId: BOT_CHAT_ID,
      sender: MY_HUID,
      senderKeyId: ring.sender.keyId,
      senderPrivateKey: ring.sender.privateKey,
      recipient: ring.recipients[0],
      syncId: syncId(1),
      insertedAt: '2026-09-08T07:01:00.000Z',
      inner: makeInnerText({
        msgId: syncId(1),
        from: MY_HUID,
        timestamp: '2026-09-08T07:01:00.000Z',
        groupChatId: BOT_CHAT_ID,
        body: 'Нужна помощь с доступом',
      }),
    }),
    await makeBotAppEvent({
      syncId: syncId(2),
      insertedAt: '2026-09-08T07:02:00.000Z',
      inner: {
        status: 'ok',
        body: 'Создана заявка №42',
        link: {
          url: 'https://example.test/tickets/42',
          url_title: 'Бот поддержки',
        },
        reply: {
          sync_id: syncId(1),
          source_name: 'Заказчиков Заказ',
          payload: {
            type: 'text',
            from: MY_HUID,
            body: 'Нужна помощь с доступом',
            mentions: [],
          },
        },
        files: [],
        mentions: [],
      },
    }),
  ];
}

beforeAll(async () => {
  await sodium.ready;
  ring = await makeKeyRing();
  historyEvents = await buildHistory();
});

beforeEach(async () => {
  server = await startToolServer({
    ring,
    chats: CHATS,
    profiles: PROFILES,
    myHuid: MY_HUID,
  });
  server.mock.respondTo(EVENTS_HISTORY_EVENT, () => ({
    status: 'ok',
    response: { history: [...historyEvents].reverse(), has_more_events: false },
  }));
  server.mock.respondTo(EVENT_INFO_EVENT, (frame) => {
    const ids = (frame.payload as { sync_ids?: string[] }).sync_ids ?? [];
    const matched = historyEvents.filter((event) => ids.includes(String(event['sync_id'])));
    return { status: 'ok', response: { info: matched } };
  });
});

afterEach(async () => {
  await server.close();
});

describe('чаты BotX в list_chats и search', () => {
  it('list_chats называет чат именем бота из справки, а без профиля сохраняет заглушку', async () => {
    const listed = await server.callTool<ListChatsResult>('list_chats', {});
    const byId = new Map(listed.chats.map((chat) => [chat.chat_id, chat]));

    expect(byId.get(BOT_CHAT_ID)?.name).toBe('Бот поддержки');
    expect(byId.get(BOT_CHAT_ID)?.peer_huid).toBe(BOT_HUID);
    expect(byId.get(NAMELESS_BOT_CHAT_ID)?.name).toBe('botx personal chat');
    expect(byId.get(NAMELESS_BOT_CHAT_ID)?.peer_huid).toBe(NAMELESS_PEER_HUID);
  });

  it('search находит бота в chats по имени, но не включает его в контакты людей users', async () => {
    const result = await server.callTool<SearchResult>('search', { query: 'поддержки' });

    expect(result.chats?.map((chat) => chat.chat_id)).toEqual([BOT_CHAT_ID]);
    expect(result.users).toEqual([]);
  });
});

describe('чтение сообщений app_event в чате BotX', () => {
  it('get_history резолвит бот по имени и расшифровывает и message_new, и app_event', async () => {
    const result = await server.callTool<GetHistoryResult>('get_history', { chat: 'поддержки' });
    if (result.status !== 'ok') {
      throw new Error(`ожидался ok, получено ${result.status}`);
    }

    expect(result.chat_id).toBe(BOT_CHAT_ID);
    expect(result.decrypt_error_summary).toBeUndefined();
    expect(result.messages).toHaveLength(2);

    const [userMsg, botMsg] = result.messages;
    expect(userMsg?.text).toBe('Нужна помощь с доступом');
    expect(userMsg?.chat_name).toBe('Бот поддержки');

    expect(botMsg?.event_type).toBe('app_event');
    expect(botMsg?.type).toBe('bot_notification');
    expect(botMsg?.text).toBe('Создана заявка №42');
    expect(botMsg?.from).toBe(BOT_HUID);
    expect(botMsg?.link).toEqual({ url: 'https://example.test/tickets/42' });
    expect(botMsg?.reply_to).toEqual({
      message_id: syncId(1),
      from: MY_HUID,
      from_name: 'Заказчиков Заказ',
      text_preview: 'Нужна помощь с доступом',
    });
    expect(botMsg?.decrypt_error).toBeUndefined();
  });

  it('get_message точечно читает и расшифровывает app_event по sync_id', async () => {
    const result = await server.callTool<GetMessageResult>('get_message', {
      chat: BOT_CHAT_ID,
      message_id: syncId(2),
    });
    if (result.status !== 'ok') {
      throw new Error(`ожидался ok, получено ${result.status}`);
    }

    expect(result.message.event_type).toBe('app_event');
    expect(result.message.type).toBe('bot_notification');
    expect(result.message.text).toBe('Создана заявка №42');
    expect(result.message.decrypt_error).toBeUndefined();
  });

  it('app_event без payload.event остаётся в выдаче с decrypt_error слоя client', async () => {
    const brokenAppEvent = {
      sync_id: syncId(9),
      group_chat_id: BOT_CHAT_ID,
      event_type: 'app_event',
      inserted_at: '2026-09-08T07:03:00.000Z',
      sender: BOT_HUID,
      sender_key_id: ring.sender.keyId,
      key: {
        key_id: ring.recipients[0].keyId,
        key: 'обёртка',
        algo: 'xsalsa20:xchacha20_aead_ietf',
      },
      payload: { event_type: 'bot_notification', meta: {} },
      read_by: [],
    };
    server.mock.respondTo(EVENTS_HISTORY_EVENT, () => ({
      status: 'ok',
      response: { history: [brokenAppEvent], has_more_events: false },
    }));

    const result = await server.callTool<GetHistoryResult>('get_history', { chat: BOT_CHAT_ID });
    if (result.status !== 'ok') {
      throw new Error(`ожидался ok, получено ${result.status}`);
    }

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]?.decrypt_error).toContain('без полного конверта');
    expect(result.messages[0]?.type).toBeUndefined();
    expect(result.decrypt_error_summary).toEqual({
      count: 1,
      layers: ['client'],
      transient: false,
    });
  });
});
