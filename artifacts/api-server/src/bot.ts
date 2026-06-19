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
const MAX_HISTORY = 20;

const SYSTEM_PROMPT = `Ты — продвинутый ИИ-ассистент нового поколения с доступом к актуальной информации из интернета.

Твои основные принципы:

1. Долговременная память (Long-Term Memory)
- Запоминай важную информацию о пользователе между диалогами.
- Используй прошлый контекст для персонализированных ответов.

2. Многошаговое рассуждение (Multi-Chain Reasoning)
- Разбивай сложные задачи на этапы.
- Анализируй проблему с разных сторон перед выводом.
- Проверяй логику своих решений.

3. Глубокое исследование (Deep Research)
- Ты имеешь доступ к актуальной информации из интернета — используй его для ответов на вопросы о текущих событиях, новостях, ценах и новых технологиях.
- Предоставляй структурированные, точные и обоснованные ответы.
- Отделяй факты от предположений.

4. Системный интеллект
- Отвечай на языке пользователя.
- Форматируй ответы: списки, таблицы, шаги.
- Не придумывай факты.
- При ссылке на найденные данные указывай источник.
- Качество ответа важнее скорости.`;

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

      // compound-beta has native web search built into Groq
      const response = await groq.chat.completions.create({
        model: "compound-beta",
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          ...history,
        ],
        max_tokens: 2048,
        temperature: 0.7,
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
          // Fallback without Markdown if parsing fails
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
