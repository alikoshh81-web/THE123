import TelegramBot from "node-telegram-bot-api";
import Groq from "groq-sdk";
import { logger } from "./lib/logger";

const token = process.env["TELEGRAM_BOT_TOKEN"];
const groqApiKey = process.env["GROQ_API_KEY"];

if (!token) throw new Error("TELEGRAM_BOT_TOKEN is required");
if (!groqApiKey) throw new Error("GROQ_API_KEY is required");

const groq = new Groq({ apiKey: groqApiKey });

type ChatMessage = { role: "user" | "assistant"; content: string };
const userHistories = new Map<number, ChatMessage[]>();
const MAX_HISTORY = 10;

function getSystemPrompt(): string {
  const today = new Date().toLocaleDateString("ru-RU", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return `Ты — продвинутый AI-ассистент с доступом к актуальной информации через инструменты поиска.

⚠️ ВАЖНО: Сейчас ${today}. Текущий год — 2026. Ты работаешь в 2026 году. Никогда не говори, что не знаешь текущую дату или год.

Правила:
- Для вопросов о событиях, технологиях, продуктах после 2023 — ВСЕГДА вызывай search_web.
- Для последних новостей — используй search_news.
- Отвечай на языке пользователя. Форматируй ответы: списки, шаги, таблицы.
- Не придумывай факты. Указывай источники при использовании найденных данных.
- Никогда не отказывайся называть текущую дату — она указана выше.`;
}

const TOOLS: Groq.Chat.Completions.Tool[] = [
  {
    type: "function",
    function: {
      name: "search_web",
      description:
        "Search Wikipedia for factual information about technologies, products, people, events. Best for: GPU models, companies, scientific topics, historical events.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query in English." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_news",
      description:
        "Search latest technology and world news. Use for: current events, recent announcements, breaking news.",
      parameters: {
        type: "object",
        properties: {
          topic: {
            type: "string",
            description: "News topic keyword in English (e.g. 'AI', 'GPU', 'Ukraine').",
          },
        },
        required: ["topic"],
      },
    },
  },
];

// --- Wikipedia search + summary ---
async function searchWeb(query: string): Promise<string> {
  logger.info({ query }, "Wikipedia search");
  try {
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=3`;
    const searchRes = await fetch(searchUrl, { signal: AbortSignal.timeout(8000) });
    if (!searchRes.ok) throw new Error(`HTTP ${searchRes.status}`);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const searchData = (await searchRes.json()) as any;
    const hits = searchData?.query?.search as Array<{ title: string; snippet: string }> | undefined;

    if (!hits?.length) return `По запросу "${query}" на Wikipedia ничего не найдено.`;

    // Fetch full summary for top result
    const topTitle = hits[0].title;
    const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle)}`;
    const summaryRes = await fetch(summaryUrl, { signal: AbortSignal.timeout(8000) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const summaryData = summaryRes.ok ? ((await summaryRes.json()) as any) : null;

    const parts: string[] = [];

    if (summaryData?.extract) {
      parts.push(`📖 **${summaryData.title}** (Wikipedia)\n${summaryData.extract}\n🔗 ${summaryData.content_urls?.desktop?.page ?? ""}`);
    }

    // Add snippets from other results
    const others = hits.slice(1).map((h) => {
      const clean = h.snippet.replace(/<[^>]+>/g, "");
      return `• **${h.title}**: ${clean}`;
    });
    if (others.length) parts.push(others.join("\n"));

    return parts.join("\n\n");
  } catch (err) {
    logger.error({ err, query }, "Wikipedia search failed");
    return `Поиск по запросу "${query}" недоступен.`;
  }
}

// --- BBC News RSS ---
async function searchNews(topic: string): Promise<string> {
  logger.info({ topic }, "News RSS search");
  const feeds = [
    { name: "BBC Technology", url: "https://feeds.bbci.co.uk/news/technology/rss.xml" },
    { name: "BBC World", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
  ];

  try {
    for (const feed of feeds) {
      const res = await fetch(feed.url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;

      const xml = await res.text();
      const items = [...xml.matchAll(/<item>[\s\S]*?<\/item>/g)];

      const topicLower = topic.toLowerCase();
      const matched = items
        .map((m) => {
          const titleMatch = m[0].match(/<title><!\[CDATA\[(.+?)\]\]><\/title>/);
          const descMatch = m[0].match(/<description><!\[CDATA\[(.+?)\]\]><\/description>/);
          const linkMatch = m[0].match(/<link>(https?[^<]+)<\/link>/);
          const pubMatch = m[0].match(/<pubDate>([^<]+)<\/pubDate>/);
          return {
            title: titleMatch?.[1] ?? "",
            desc: descMatch?.[1] ?? "",
            link: linkMatch?.[1] ?? "",
            date: pubMatch?.[1] ?? "",
          };
        })
        .filter(
          (item) =>
            item.title &&
            (topicLower === "" ||
              item.title.toLowerCase().includes(topicLower) ||
              item.desc.toLowerCase().includes(topicLower)),
        )
        .slice(0, 5);

      if (matched.length) {
        const formatted = matched
          .map((item, i) => `[${i + 1}] **${item.title}**\n${item.desc}\n📅 ${item.date}\n🔗 ${item.link}`)
          .join("\n\n");
        return `Новости по теме "${topic}" (${feed.name}):\n\n${formatted}`;
      }
    }

    // If no topic match, return latest tech headlines
    const res = await fetch(feeds[0].url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error("Feed unavailable");
    const xml = await res.text();
    const items = [...xml.matchAll(/<item>[\s\S]*?<\/item>/g)].slice(0, 5);
    const headlines = items.map((m, i) => {
      const t = m[0].match(/<title><!\[CDATA\[(.+?)\]\]><\/title>/)?.[1] ?? "";
      const l = m[0].match(/<link>(https?[^<]+)<\/link>/)?.[1] ?? "";
      return `[${i + 1}] ${t} — ${l}`;
    });
    return `Последние технологические новости (BBC):\n\n${headlines.join("\n")}`;
  } catch (err) {
    logger.error({ err, topic }, "News search failed");
    return `Не удалось загрузить новости по теме "${topic}".`;
  }
}

// --- Agent loop ---
async function runAgentLoop(
  messages: Groq.Chat.Completions.ChatCompletionMessageParam[],
  onTyping: () => Promise<void>,
): Promise<string> {
  for (let i = 0; i < 5; i++) {
    await onTyping();

    const response = await groq.chat.completions.create({
      model: "llama-3.3-70b-versatile",
      messages,
      tools: TOOLS,
      tool_choice: "auto",
      max_tokens: 1024,
      temperature: 0.7,
    });

    const choice = response.choices[0];
    if (!choice) break;
    const msg = choice.message;

    if (choice.finish_reason === "tool_calls" && msg.tool_calls?.length) {
      messages.push(msg);
      for (const call of msg.tool_calls) {
        let result = "";
        if (call.function.name === "search_web") {
          const args = JSON.parse(call.function.arguments) as { query: string };
          result = await searchWeb(args.query);
        } else if (call.function.name === "search_news") {
          const args = JSON.parse(call.function.arguments) as { topic: string };
          result = await searchNews(args.topic);
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: result });
      }
      continue;
    }

    return msg.content ?? "Не удалось получить ответ.";
  }
  return "Не удалось завершить запрос. Попробуйте переформулировать.";
}

// --- Bot ---
export function startBot(): void {
  const bot = new TelegramBot(token!, { polling: true });
  logger.info("Telegram bot started (polling)");

  bot.onText(/\/start/, async (msg) => {
    userHistories.delete(msg.chat.id);
    await bot.sendMessage(
      msg.chat.id,
      "Привет! Я AI-ассистент с поиском в интернете 🌐\n\nИщу информацию через Wikipedia и свежие новости через BBC News.\n\nКоманды:\n/start — начать заново\n/clear — очистить историю",
    );
  });

  bot.onText(/\/clear/, async (msg) => {
    userHistories.delete(msg.chat.id);
    await bot.sendMessage(msg.chat.id, "История очищена ✅");
  });

  bot.on("message", async (msg) => {
    const chatId = msg.chat.id;
    const text = msg.text;
    if (!text || text.startsWith("/")) return;

    const history = userHistories.get(chatId) ?? [];
    history.push({ role: "user", content: text });
    if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);

    try {
      await bot.sendChatAction(chatId, "typing");

      const messages: Groq.Chat.Completions.ChatCompletionMessageParam[] = [
        { role: "system", content: getSystemPrompt() },
        ...history,
      ];

      const reply = await runAgentLoop(messages, () =>
        bot.sendChatAction(chatId, "typing"),
      );

      history.push({ role: "assistant", content: reply });
      userHistories.set(chatId, history);

      await bot
        .sendMessage(chatId, reply, { parse_mode: "Markdown" })
        .catch(() => bot.sendMessage(chatId, reply));
    } catch (err) {
      logger.error({ err, chatId }, "Bot error");
      await bot.sendMessage(chatId, "Произошла ошибка. Попробуйте ещё раз.");
    }
  });

  bot.on("polling_error", (err) => {
    logger.error({ err }, "Telegram polling error");
  });
}
