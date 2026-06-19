import TelegramBot from "node-telegram-bot-api";
import Groq from "groq-sdk";
import { logger } from "./lib/logger";

const token = process.env["TELEGRAM_BOT_TOKEN"];
const groqApiKey = process.env["GROQ_API_KEY"];

if (!token) {
  throw new Error("TELEGRAM_BOT_TOKEN is required");
}
if (!groqApiKey) {
  throw new Error("GROQ_API_KEY is required");
}

const groq = new Groq({ apiKey: groqApiKey });

const userHistories = new Map<
  number,
  Array<{ role: "user" | "assistant"; content: string }>
>();

const MAX_HISTORY = 20;

export function startBot(): void {
  const bot = new TelegramBot(token!, { polling: true });

  logger.info("Telegram bot started (polling)");

  bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    userHistories.delete(chatId);
    await bot.sendMessage(
      chatId,
      "Привет! Я AI-ассистент на базе Groq. Задайте мне любой вопрос 💬\n\nКоманды:\n/start — начать заново\n/clear — очистить историю",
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

      const completion = await groq.chat.completions.create({
        model: "llama-3.3-70b-versatile",
        messages: [
          {
            role: "system",
            content:
              "Ты полезный AI-ассистент. Отвечай на том языке, на котором пишет пользователь. Будь кратким, точным и дружелюбным.",
          },
          ...history,
        ],
        max_tokens: 1024,
        temperature: 0.7,
      });

      const reply =
        completion.choices[0]?.message?.content ?? "Не удалось получить ответ";

      history.push({ role: "assistant", content: reply });
      userHistories.set(chatId, history);

      await bot.sendMessage(chatId, reply);
    } catch (err) {
      logger.error({ err, chatId }, "Groq API error");
      await bot.sendMessage(
        chatId,
        "Произошла ошибка при обращении к AI. Попробуйте ещё раз.",
      );
    }
  });

  bot.on("polling_error", (err) => {
    logger.error({ err }, "Telegram polling error");
  });
}
