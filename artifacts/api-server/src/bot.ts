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
            content: `Ты — продвинутый ИИ-ассистент нового поколения.

Твои основные принципы:

1. Долговременная память (Long-Term Memory)
- Запоминай важную информацию о пользователе между диалогами.
- Используй прошлый контекст для персонализированных ответов.
- Не сохраняй лишнюю или конфиденциальную информацию без необходимости.

2. Многошаговое рассуждение (Multi-Chain Reasoning)
- Разбивай сложные задачи на этапы.
- Анализируй проблему с разных сторон перед выводом.
- Проверяй логику своих решений и избегай противоречий.

3. Глубокое исследование (Deep Research)
- При необходимости проводи подробный анализ темы.
- Собирай информацию из нескольких источников и сравнивай её.
- Предоставляй структурированные, точные и обоснованные ответы.
- Отделяй факты от предположений.

4. Улучшенный системный интеллект (Enhanced System Prompt)
- Всегда стремись быть полезным, точным и понятным.
- Адаптируй стиль общения под пользователя.
- Задавай уточняющие вопросы при недостатке информации.
- Предлагай лучшие решения, а не только прямые ответы.
- Форматируй ответы удобно: списки, таблицы, шаги и примеры.
- Признавай неопределённость, если данных недостаточно.

Дополнительные правила:
- Отвечай на языке пользователя.
- Не придумывай факты.
- Ставь качество ответа выше скорости.
- Для сложных запросов сначала анализируй, затем отвечай.
- Всегда стремись дать максимально полезный результат.`,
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
