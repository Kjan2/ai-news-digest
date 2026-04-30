import type { SourceConfig } from "../src/lib/types.js";

export const sources: SourceConfig[] = [
  {
    id: "openai-news",
    name: "OpenAI News",
    feedUrl: "https://openai.com/news/rss.xml",
    category: "industry",
    weight: 5,
    extractMode: "feed-first",
    enabled: true
  },
  {
    id: "deepmind-news",
    name: "Google DeepMind",
    feedUrl: "https://deepmind.google/blog/rss.xml",
    category: "industry",
    weight: 5,
    extractMode: "feed-first",
    enabled: true
  },
  {
    id: "huggingface-blog",
    name: "Hugging Face Blog",
    feedUrl: "https://huggingface.co/blog/feed.xml",
    category: "industry",
    weight: 4,
    extractMode: "feed-first",
    enabled: true
  },
  {
    id: "google-blog-ai",
    name: "Google AI Blog",
    feedUrl: "https://blog.google/technology/ai/rss/",
    category: "industry",
    weight: 4,
    extractMode: "feed-first",
    enabled: true
  },
  {
    id: "techcrunch-ai",
    name: "TechCrunch AI",
    feedUrl: "https://techcrunch.com/category/artificial-intelligence/feed/",
    category: "industry",
    weight: 3,
    extractMode: "feed-first",
    enabled: true
  },
  {
    id: "venturebeat-ai",
    name: "VentureBeat AI",
    feedUrl: "https://venturebeat.com/category/ai/feed/",
    category: "industry",
    weight: 3,
    extractMode: "feed-first",
    enabled: true
  },
  {
    id: "microsoft-research-blog",
    name: "Microsoft Research Blog",
    feedUrl: "https://www.microsoft.com/en-us/research/blog/feed/",
    category: "research",
    weight: 3,
    extractMode: "feed-first",
    enabled: true
  },
  {
    id: "arxiv-cs-ai",
    name: "arXiv cs.AI",
    feedUrl: "http://export.arxiv.org/rss/cs.AI",
    category: "research",
    weight: 4,
    extractMode: "feed-only",
    digestGroup: "arxiv",
    digestGroupMaxEntries: 2,
    enabled: true
  },
  {
    id: "arxiv-cs-lg",
    name: "arXiv cs.LG",
    feedUrl: "http://export.arxiv.org/rss/cs.LG",
    category: "research",
    weight: 4,
    extractMode: "feed-only",
    digestGroup: "arxiv",
    digestGroupMaxEntries: 2,
    enabled: true
  }
];
