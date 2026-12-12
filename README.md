# YouTube MCP Worker for Muse

Servidor MCP remoto no **Cloudflare Workers** (Streamable HTTP) para a
**YouTube Data API v3**, pensado para o **Meta Muse** como Custom Connector,
mas compatível com qualquer cliente MCP que aceite URL remota com header
`Authorization: Bearer`.

Ele nasceu para um fluxo simples: **ler os comentários novos do seu canal e
triar com um modelo de classificação** (elogio, dúvida, pedido, crítica,
spam), sem abrir o YouTube Studio.

> Cada pessoa faz deploy do **próprio** Worker com a **própria** chave.
> Este repositório não contém nenhuma credencial. Nunca compartilhe a URL
> do seu Worker junto com o token.

## Camadas

### Camada 1 — chave de API (leitura, o padrão)

Só precisa de uma chave da YouTube Data API v3. Cota gratuita de
**10.000 unidades/dia**; as ferramentas de leitura custam 1–2 unidades por
chamada, então dá para triar comentários o dia inteiro.

| Ferramenta | O que faz |
| --- | --- |
| `youtube_channel` | Estatísticas do canal por handle ou ID |
| `youtube_videos` | Vídeos recentes via playlist de uploads |
| `youtube_comments` | Comentários principais de um vídeo |
| `youtube_channel_comments` | Comentários novos dos vídeos recentes, com `is_owner`, pronto para triagem |
| `youtube_video_stats` | Views, likes e comentários de vídeos |

### Camada 2 — OAuth (opcional, escrita)

Publicar, responder e moderar exige login OAuth do dono do canal. É um
módulo opcional: sem ele, as ferramentas abaixo retornam um erro explicando
o que falta, e a camada 1 continua funcionando.

| Ferramenta | O que faz |
| --- | --- |
| `youtube_reply_comment` | Responde um comentário como o canal |
| `youtube_moderate_comment` | Publica, segura para revisão ou rejeita um comentário |
| `youtube_update_video` | Atualiza título, descrição e tags de um vídeo seu |

Upload de vídeo não está incluído: o upload resumível da API não combina bem
com um Worker stateless. Faça upload pelo Studio e use este servidor para
ler, triar, responder e ajustar metadados.

## Deploy

Pré-requisitos: conta Cloudflare, Node.js, e uma chave da
[YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com)
(crie um projeto no Google Cloud, ative a API, depois
**Credenciais → Criar credenciais → Chave de API**). É grátis e não pede
cartão.

```bash
git clone https://github.com/dieguesmosken/youtube-mcp-worker-muse.git
cd youtube-mcp-worker-muse
npm install

# Segredos: digite os valores quando o terminal pedir.
# Eles ficam só na Cloudflare, nunca no código.
npx wrangler secret put YOUTUBE_API_KEY
npx wrangler secret put MCP_AUTH_TOKEN   # gere um: openssl rand -hex 32

npx wrangler deploy
```

Teste:

```bash
curl https://youtube-mcp-worker.SEU-SUBDOMINIO.workers.dev/health

curl -X POST https://youtube-mcp-worker.SEU-SUBDOMINIO.workers.dev/mcp \
  -H "Authorization: Bearer SEU-MCP-AUTH-TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Registrar no Muse

Use o [`connector.yaml.example`](connector.yaml.example) como base nos
Custom Connectors do Muse, trocando URL e token pelos seus. O mesmo Worker
serve para outros clientes MCP com header Bearer; só muda onde você cadastra
a URL e o token. O ChatGPT, na data deste README, só aceita OAuth ou sem
autenticação em servidores MCP personalizados, então um Worker com Bearer
fixo não conecta direto nele — não desative a autenticação para contornar.

## Ativar a camada 2 (OAuth)

1. No mesmo projeto do Google Cloud, crie credenciais **OAuth 2.0** do tipo
   aplicativo Web e configure a tela de consentimento com o escopo
   `https://www.googleapis.com/auth/youtube.force-ssl`.
2. Gere um **refresh token** para a sua conta (por exemplo pelo
   [OAuth Playground](https://developers.google.com/oauthplayground) usando
   as suas próprias credenciais, com "Use your own OAuth credentials").
3. Cadastre os três secrets e faça deploy de novo:

```bash
npx wrangler secret put YOUTUBE_OAUTH_CLIENT_ID
npx wrangler secret put YOUTUBE_OAUTH_CLIENT_SECRET
npx wrangler secret put YOUTUBE_OAUTH_REFRESH_TOKEN
npx wrangler deploy
```

Atenção: enquanto o app OAuth estiver em modo de teste, o refresh token
expira em 7 dias. Para uso contínuo, publique o app na tela de consentimento
(a verificação do Google pode ser exigida para escopos sensíveis).

## Segurança

- A chave do YouTube e os tokens OAuth vivem só como secrets da Cloudflare.
- O Worker exige `Authorization: Bearer <MCP_AUTH_TOKEN>` em `/mcp`.
- `.dev.vars` está no `.gitignore`; o exemplo só tem placeholders.
- Trate URL + token juntos como uma senha: quem tem os dois usa a sua cota
  e, com a camada 2 ativa, age como o seu canal.

## Licença

MIT. Veja [LICENSE](LICENSE).
