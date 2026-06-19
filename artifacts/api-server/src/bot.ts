import TelegramBot from "node-telegram-bot-api";
import Groq from "groq-sdk";
import { logger } from "./lib/logger";

const token = process.env["TELEGRAM_BOT_TOKEN"];
const groqApiKey = process.env["GROQ_API_KEY"];

if (!token) throw new Error("TELEGRAM_BOT_TOKEN is required");
if (!groqApiKey) throw new Error("GROQ_API_KEY is required");

const groq = new Groq({ apiKey: groqApiKey });

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

const userHistories = new Map<number, ChatMessage[]>();
const MAX_HISTORY = 8;

const SYSTEM_PROMPT = `Ты — продвинутый AI-ассистент с доступом к актуальной информации из интернета (веб-поиск встроен).

Правила:
- Для вопросов о текущих событиях, новостях, ценах, технологиях — используй поиск.
- Отвечай на языке пользователя.
- Форматируй ответы: списки, таблицы, шаги.
- Не придумывай факты. При использовании найденных данных указывай источник.
- Разбивай сложные задачи на этапы. Качество важнее скорости.
- Признавай неопределённость, если данных недостаточно.`;

export function startBot(): void {
  const bot = new TelegramBot(token!, { polling: true });

  logger.info("Telegram bot started (polling)");

  bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    userHistories.delete(chatId);
    await bot.sendMessage(
      chatId,
      "Привет! Я продвинутый AI-ассистент с доступом к интернету 🌐\n\nМогу искать актуальную информацию, новости, факты — без ограничения по дате.\n\nКоманды:\n/start — начать заново\n/clear — очистить историю",
    );
  });

  bot.onText(/\/clear/, async (msg) => {
    const chatId = msg.chat.id;
    userHistories.delete(chatId);
    await bot.sendMessage(chatId, "История очищена ✅");
  });

  bot.on("message", async (msg) => {
    const chatId = msg.chat.id;
    const text = msg.text;

    if (!text || text.startsWith("/")) return;

    const history = userHistories.get(chatId) ?? [];
    history.push({ role: "user", content: text });
    if (history.length > MAX_HISTORY) {
      history.splice(0, history.length - MAX_HISTORY);
    }

    try {
      await bot.sendChatAction(chatId, "typing");

      const makeRequest = async (msgs: ChatMessage[]) =>
        groq.chat.completions.create({
          model: "compound-beta",
          messages: [{ role: "system", content: SYSTEM_PROMPT }, ...msgs],
          max_tokens: 1024,
          temperature: 0.7,
        });

      let response = await makeRequest(history).catch(async (err) => {
        // If too large, trim to last 2 messages and retry
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if ((err as any)?.status === 413) {
          logger.warn({ chatId }, "Request too large, trimming history");
          const trimmed = history.slice(-2);
          userHistories.set(chatId, trimmed);
          return makeRequest(trimmed);
        }
        throw err;
      });

      const choice = response.choices[0];
      const reply = choice?.message?.content ?? "Не удалось получить ответ.";

      // Log if web search was used
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const executedTools = (response as any).executed_tools as
        | Array<{ name: string; input?: unknown }>
        | undefined;
      if (executedTools?.length) {
        const toolNames = executedTools.map((t) => t.name).join(", ");
        logger.info({ chatId, tools: toolNames }, "Compound model used tools");
      }

      history.push({ role: "assistant", content: reply });
      userHistories.set(chatId, history);

      await bot.sendMessage(chatId, reply, { parse_mode: "Markdown" }).catch(
        async () => {
          await bot.sendMessage(chatId, reply);
        },
      );
    } catch (err) {
      logger.error({ err, chatId }, "Bot error");
      await bot.sendMessage(chatId, "Произошла ошибка. Попробуйте ещё раз.");
    }
  });

  bot.on("polling_error", (err) => {
    logger.error({ err }, "Telegram polling error");
  });
}
