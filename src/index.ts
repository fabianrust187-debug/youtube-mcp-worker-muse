import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

interface Env {
  YOUTUBE_API_KEY: string;
  MCP_AUTH_TOKEN: string;
  // Camada 2 (opcional): OAuth do dono do canal
  YOUTUBE_OAUTH_CLIENT_ID?: string;
  YOUTUBE_OAUTH_CLIENT_SECRET?: string;
  YOUTUBE_OAUTH_REFRESH_TOKEN?: string;
}

const API = "https://www.googleapis.com/youtube/v3";

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

async function ytGet(env: Env, path: string, params: Record<string, string>): Promise<any> {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("key", env.YOUTUBE_API_KEY);
  const res = await fetch(url.toString());
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`YouTube API ${res.status}: ${data?.error?.message ?? "erro desconhecido"}`);
  }
  return data;
}

async function oauthToken(env: Env): Promise<string> {
  if (!env.YOUTUBE_OAUTH_CLIENT_ID || !env.YOUTUBE_OAUTH_CLIENT_SECRET || !env.YOUTUBE_OAUTH_REFRESH_TOKEN) {
    throw new Error(
      "OAuth não configurado. Esta ferramenta é da camada 2: cadastre YOUTUBE_OAUTH_CLIENT_ID, " +
        "YOUTUBE_OAUTH_CLIENT_SECRET e YOUTUBE_OAUTH_REFRESH_TOKEN como secrets do Worker (veja o README).",
    );
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.YOUTUBE_OAUTH_CLIENT_ID,
      client_secret: env.YOUTUBE_OAUTH_CLIENT_SECRET,
      refresh_token: env.YOUTUBE_OAUTH_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`OAuth ${res.status}: ${data?.error_description ?? data?.error ?? "falha ao renovar token"}`);
  }
  return data.access_token as string;
}

async function ytWrite(env: Env, method: string, path: string, params: Record<string, string>, body?: unknown): Promise<any> {
  const token = await oauthToken(env);
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url.toString(), {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data: any = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(`YouTube API ${res.status}: ${data?.error?.message ?? text.slice(0, 300)}`);
  }
  return data;
}

async function resolveChannel(env: Env, handle?: string, channelId?: string): Promise<any> {
  const params: Record<string, string> = { part: "snippet,statistics,contentDetails" };
  if (channelId) params.id = channelId;
  else if (handle) params.forHandle = handle.replace(/^@/, "");
  else throw new Error("Informe handle ou channel_id.");
  const data = await ytGet(env, "/channels", params);
  const item = data.items?.[0];
  if (!item) throw new Error("Canal não encontrado.");
  return item;
}

async function recentVideos(env: Env, channel: any, max: number): Promise<any[]> {
  const playlist = channel.contentDetails?.relatedPlaylists?.uploads;
  if (!playlist) throw new Error("Playlist de uploads não encontrada.");
  const data = await ytGet(env, "/playlistItems", {
    part: "snippet,contentDetails",
    playlistId: playlist,
    maxResults: String(max),
  });
  return (data.items ?? []).map((item: any) => ({
    video_id: item.contentDetails.videoId,
    title: item.snippet.title,
    published_at: item.snippet.publishedAt,
    url: `https://www.youtube.com/watch?v=${item.contentDetails.videoId}`,
  }));
}

async function videoComments(env: Env, videoId: string, max: number): Promise<any[]> {
  const data = await ytGet(env, "/commentThreads", {
    part: "snippet",
    videoId,
    order: "time",
    maxResults: String(max),
    textFormat: "plainText",
  });
  return (data.items ?? []).map((item: any) => {
    const top = item.snippet.topLevelComment.snippet;
    return {
      comment_id: item.snippet.topLevelComment.id,
      author: top.authorDisplayName,
      author_channel_id: top.authorChannelId?.value ?? null,
      text: top.textDisplay,
      likes: top.likeCount,
      published_at: top.publishedAt,
      replies: item.snippet.totalReplyCount,
    };
  });
}

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function buildServer(env: Env): McpServer {
  const server = new McpServer({ name: "youtube-mcp-worker", version: "1.0.0" });

  server.registerTool(
    "youtube_channel",
    {
      description: "Estatísticas públicas de um canal (inscritos, views, vídeos) por handle ou ID. Custa 1 unidade de cota.",
      inputSchema: {
        handle: z.string().optional().describe("Handle do canal, ex.: @teuzin0dev"),
        channel_id: z.string().optional().describe("ID do canal, ex.: UC..."),
      },
    },
    async ({ handle, channel_id }) => {
      const channel = await resolveChannel(env, handle, channel_id);
      return textResult({
        channel_id: channel.id,
        title: channel.snippet.title,
        handle: channel.snippet.customUrl ?? null,
        statistics: channel.statistics,
      });
    },
  );

  server.registerTool(
    "youtube_videos",
    {
      description: "Vídeos mais recentes de um canal, via playlist de uploads (sem usar a busca cara). Custa 2 unidades de cota.",
      inputSchema: {
        handle: z.string().optional(),
        channel_id: z.string().optional(),
        max: z.number().int().min(1).max(50).default(10),
      },
    },
    async ({ handle, channel_id, max }) => {
      const channel = await resolveChannel(env, handle, channel_id);
      return textResult(await recentVideos(env, channel, max));
    },
  );

  server.registerTool(
    "youtube_comments",
    {
      description: "Comentários principais mais recentes de um vídeo. Custa 1 unidade de cota.",
      inputSchema: {
        video_id: z.string(),
        max: z.number().int().min(1).max(100).default(20),
      },
    },
    async ({ video_id, max }) => textResult(await videoComments(env, video_id, max)),
  );

  server.registerTool(
    "youtube_channel_comments",
    {
      description:
        "Comentários novos dos vídeos recentes de um canal, ordenados do mais novo para o mais antigo, " +
        "com is_owner marcando comentários do próprio dono. Pronto para triagem com um modelo de classificação.",
      inputSchema: {
        handle: z.string().optional(),
        channel_id: z.string().optional(),
        videos: z.number().int().min(1).max(20).default(5),
        max_per_video: z.number().int().min(1).max(100).default(20),
      },
    },
    async ({ handle, channel_id, videos, max_per_video }) => {
      const channel = await resolveChannel(env, handle, channel_id);
      const recent = await recentVideos(env, channel, videos);
      const all: any[] = [];
      for (const video of recent) {
        let found: any[] = [];
        try {
          found = await videoComments(env, video.video_id, max_per_video);
        } catch {
          found = []; // comentários desativados neste vídeo
        }
        for (const comment of found) {
          all.push({
            ...comment,
            video_id: video.video_id,
            video_title: video.title,
            is_owner: comment.author_channel_id === channel.id,
          });
        }
      }
      all.sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)));
      return textResult({ channel_id: channel.id, comments: all });
    },
  );

  server.registerTool(
    "youtube_video_stats",
    {
      description: "Estatísticas de um ou mais vídeos (views, likes, comentários). Custa 1 unidade de cota.",
      inputSchema: { video_ids: z.array(z.string()).min(1).max(50) },
    },
    async ({ video_ids }) => {
      const data = await ytGet(env, "/videos", { part: "snippet,statistics", id: video_ids.join(",") });
      return textResult(
        (data.items ?? []).map((item: any) => ({
          video_id: item.id,
          title: item.snippet.title,
          published_at: item.snippet.publishedAt,
          statistics: item.statistics,
        })),
      );
    },
  );

  // ---- Camada 2 (OAuth opcional) ----

  server.registerTool(
    "youtube_reply_comment",
    {
      description: "Responde um comentário como o dono do canal. Requer OAuth configurado (camada 2).",
      inputSchema: { parent_id: z.string().describe("ID do comentário principal"), text: z.string().min(1) },
    },
    async ({ parent_id, text }) => {
      const data = await ytWrite(env, "POST", "/comments", { part: "snippet" }, {
        snippet: { parentId: parent_id, textOriginal: text },
      });
      return textResult({ reply_id: data.id, text: data.snippet?.textDisplay ?? text });
    },
  );

  server.registerTool(
    "youtube_moderate_comment",
    {
      description: "Modera um comentário do seu canal: published, heldForReview ou rejected. Requer OAuth (camada 2).",
      inputSchema: {
        comment_id: z.string(),
        status: z.enum(["published", "heldForReview", "rejected"]),
        ban_author: z.boolean().default(false),
      },
    },
    async ({ comment_id, status, ban_author }) => {
      await ytWrite(env, "POST", "/comments/setModerationStatus", {
        id: comment_id,
        moderationStatus: status,
        banAuthor: String(ban_author),
      });
      return textResult({ comment_id, status, ban_author });
    },
  );

  server.registerTool(
    "youtube_update_video",
    {
      description: "Atualiza título, descrição e/ou tags de um vídeo seu. Requer OAuth (camada 2).",
      inputSchema: {
        video_id: z.string(),
        title: z.string().optional(),
        description: z.string().optional(),
        tags: z.array(z.string()).optional(),
      },
    },
    async ({ video_id, title, description, tags }) => {
      const token = await oauthToken(env);
      const current = await ytGet(env, "/videos", { part: "snippet", id: video_id });
      const snippet = current.items?.[0]?.snippet;
      if (!snippet) throw new Error("Vídeo não encontrado.");
      const updated = {
        ...snippet,
        ...(title !== undefined ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(tags !== undefined ? { tags } : {}),
      };
      const res = await fetch(`${API}/videos?part=snippet`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: video_id, snippet: updated }),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`YouTube API ${res.status}: ${data?.error?.message ?? "erro"}`);
      return textResult({ video_id, title: data.snippet?.title });
    },
  );

  return server;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "youtube-mcp-worker" });
    }
    if (url.pathname !== "/mcp") {
      return new Response("Not found", { status: 404 });
    }
    const auth = request.headers.get("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!env.MCP_AUTH_TOKEN || !timingSafeEqual(token, env.MCP_AUTH_TOKEN)) {
      return new Response("Unauthorized", { status: 401 });
    }
    const server = buildServer(env);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
