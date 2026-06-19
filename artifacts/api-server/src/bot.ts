import TelegramBot from "node-telegram-bot-api";
import Groq from "groq-sdk";
import { createRequire } from "module";
import { logger } from "./lib/logger";

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dds: any = require("duck-duck-scrape");

const token = process.env["TELEGRAM_BOT_TOKEN"];
const groqApiKey = process.env["GROQ_API_KEY"];

if (!token) throw new Error("TELEGRAM_BOT_TOKEN is required");
if (!groqApiKey) throw new Error("GROQ_API_KEY is required");

const groq = new Groq({ apiKey: groqApiKey });

type ChatMessage = {
  role: "user" | "assistant" | "tool";
  content: string;
  tool_call_id?: string;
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
- Для актуальных вопросов (новости, события, данные после 2023) ВСЕГДА используй инструмент search_web.
- Используй поиск для проверки фактов, текущих цен, последних событий, новых технологий.
- Можешь делать несколько поисковых запросов для полного исследования темы.
- Отделяй факты от предположений.

4. Системный интеллект
- Отвечай на языке пользователя.
- Форматируй ответы: списки, таблицы, шаги.
- Не придумывай факты — используй поиск.
- При ссылке на найденные данные указывай источник.
- Качество ответа важнее скорости.`;

const TOOLS: Groq.Chat.Completions.Tool[] = [
  {
    type: "function",
    function: {
      name: "search_web",
      description:
        "Search the web for current information, news, facts, prices, or any topic beyond the AI training cutoff (2023). Use this for anything that may have changed recently.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              "The search query. Be specific and include relevant context.",
          },
        },
        required: ["query"],
      },
    },
  },
];

async function searchWeb(query: string): Promise<string> {
  try {
    logger.info({ query }, "Searching web");
    const results = await dds.search(query, {
      safeSearch: dds.SafeSearchType.MODERATE,
    });

    if (!results?.results?.length) {
      return "Поиск не дал результатов.";
    }

    const top = results.results.slice(0, 5) as Array<{
      title: string;
      description: string;
      url: string;
    }>;

    const formatted = top
      .map(
        (r, i) =>
          `[${i + 1}] ${r.title}\n${r.description ?? ""}\nИсточник: ${r.url}`,
      )
      .join("\n\n");

    return `Результаты поиска по запросу "${query}":\n\n${formatted}`;
  } catch (err) {
    logger.error({ err, query }, "Web search failed");
    return `Ошибка поиска: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function runAgentLoop(
  messages: Groq.Chat.Completions.ChatCompletionMessageParam[],
  onTyping: () => Promise<void>,
): Promise<string> {
  const MAX_ITERATIONS = 5;

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    await onTyping();

    const response = await groq.chat.completions.create({
      model: "llama-3.3-70b-versatile",
      messages,
      tools: TOOLS,
      tool_choice: "auto",
      max_tokens: 2048,
      temperature: 0.7,
    });

    const choice = response.choices[0];
    if (!choice) break;

    const assistantMessage = choice.message;

    if (
      choice.finish_reason === "tool_calls" &&
      assistantMessage.tool_calls?.length
    ) {
      messages.push(assistantMessage);

      for (const toolCall of assistantMessage.tool_calls) {
        if (toolCall.function.name === "search_web") {
          const args = JSON.parse(toolCall.function.arguments) as {
            query: string;
          };
          const searchResult = await searchWeb(args.query);

          messages.push({
            role: "tool",
            tool_call_id: toolCall.id,
            content: searchResult,
          });
        }
      }

      continue;
    }

    return assistantMessage.content ?? "Не удалось получить ответ.";
  }

  return "Не удалось завершить запрос. Попробуйте переформулировать.";
}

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

      const messages: Groq.Chat.Completions.ChatCompletionMessageParam[] = [
        { role: "system", content: SYSTEM_PROMPT },
        ...history.map((m) => {
          if (m.role === "tool") {
            return {
              role: "tool" as const,
              tool_call_id: m.tool_call_id ?? "unknown",
              content: m.content,
            };
          }
          return { role: m.role as "user" | "assistant", content: m.content };
        }),
      ];

      const reply = await runAgentLoop(messages, () =>
        bot.sendChatAction(chatId, "typing"),
      );

      history.push({ role: "assistant", content: reply });
      userHistories.set(chatId, history);

      await bot.sendMessage(chatId, reply, { parse_mode: "Markdown" });
    } catch (err) {
      logger.error({ err, chatId }, "Bot error");
      await bot.sendMessage(
        chatId,
        "Произошла ошибка. Попробуйте ещё раз.",
      );
    }
  });

  bot.on("polling_error", (err) => {
    logger.error({ err }, "Telegram polling error");
  });
}
