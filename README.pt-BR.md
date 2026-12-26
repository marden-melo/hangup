<img src="https://raw.githubusercontent.com/marden-melo/hangup/main/assets/cover.webp" alt="Um orelhão laranja em uma parede azul, com o fone fora do gancho. A palavra hangup está pintada na parede." width="100%">

# Hangup

O Hangup derruba conexões MCP de propósito e mede quanto tempo o seu agente de IA fica travado.

[![CI](https://github.com/marden-melo/hangup/actions/workflows/ci.yml/badge.svg)](https://github.com/marden-melo/hangup/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/hangup)](https://www.npmjs.com/package/hangup)

[English](https://github.com/marden-melo/hangup/blob/main/README.md)

Um servidor reinicia, um proxy fecha a conexão, uma ferramenta nunca responde. O seu agente deveria perceber e seguir em frente. Muitos ficam parados, e ninguém descobre até ter um usuário olhando para um "carregando" que não acaba.

<img src="https://raw.githubusercontent.com/marden-melo/hangup/main/assets/demo.webp" alt="O Hangup testando o SDK oficial com oito falhas. Cinco delas deixam o cliente travado por 60 segundos." width="100%">

Esse é o SDK oficial em TypeScript, com as opções padrão. A gravação é real e está acelerada.

## Experimente

Aponte o seu agente para `HANGUP_URL` no lugar do seu servidor MCP:

```js
const url = process.env.HANGUP_URL ?? 'https://seu-servidor.example/mcp'
```

Em seguida, coloque depois de `--` o comando que roda o agente:

```sh
npx hangup -- node agent.js
```

O Hangup roda o comando uma vez sem quebrar nada e depois uma vez para cada falha, todas ao mesmo tempo. O relógio começa quando a chamada da ferramenta quebra e para quando o seu comando termina. Um comando que só parece travado pelo tempo total roda de novo, sozinho, porque comandos que dividem um modelo ou um banco podem fazer uns aos outros esperar. O que ele costuma fazer depois da chamada, como perguntar ao modelo qual é o próximo passo, não entra na conta. Se ele falhar e pular essa parte, todo o tempo conta. Se ele terminar bem mas pular parte desse trabalho, nem sempre dá para saber o motivo, e a linha mostra por quanto tempo ele pode ter ficado travado, a não ser que ele tenha levado mais ou menos o tempo de sempre.

Ele já vem com um pequeno servidor MCP que tem uma ferramenta, `echo`. Para testar com as suas ferramentas, coloque o Hangup na frente do seu servidor. Ele repassa tudo, menos as chamadas que quebra, e essas nunca chegam ao seu servidor:

```sh
npx hangup --target http://localhost:3000/mcp -- node agent.js
```

O comando precisa chamar pelo menos uma ferramenta e terminar sozinho. Funciona com qualquer linguagem, porque só precisa do endereço.

## O que ele quebra

| Falha        | O que acontece                               |
| ------------ | -------------------------------------------- |
| `end`        | A resposta termina sem conteúdo              |
| `cut`        | A conexão cai no meio da resposta            |
| `silent`     | A conexão fica aberta e não diz nada         |
| `keep-alive` | A conexão só envia comentários de keep-alive |
| `stall`      | O servidor nunca responde                    |
| `reset`      | A conexão é derrubada antes da resposta      |
| `http-500`   | O servidor falha com erro 500                |
| `bad-json`   | A resposta chega pela metade                 |
| `wrong-id`   | A resposta é de outro pedido                 |

## Como os clientes mais usados se saem

Quanto tempo cada cliente ficou travado, com as opções padrão:

| Falha        | [SDK TypeScript v1][v1] | [SDK TypeScript v2][v2] |      [AI SDK][ai] |  [SDK Python][py] |     [FastMCP][fm] |
| ------------ | ----------------------: | ----------------------: | ----------------: | ----------------: | ----------------: |
| `end`        |                **60 s** |                **60 s** |      menos de 1 s |      menos de 1 s |      menos de 1 s |
| `cut`        |                **60 s** |                **60 s** |      menos de 1 s |      menos de 1 s |      menos de 1 s |
| `silent`     |                **60 s** |                **60 s** |         **5 min** |         **5 min** | **mais de 6 min** |
| `keep-alive` |                **60 s** |                **60 s** | **mais de 6 min** | **mais de 6 min** | **mais de 6 min** |
| `stall`      |                **60 s** |                **60 s** |         **5 min** |         **5 min** | **mais de 6 min** |
| `reset`      |            menos de 1 s |            menos de 1 s |      menos de 1 s |      menos de 1 s |      menos de 1 s |
| `http-500`   |            menos de 1 s |            menos de 1 s |      menos de 1 s |      menos de 1 s |      menos de 1 s |
| `bad-json`   |            menos de 1 s |            menos de 1 s |      menos de 1 s |      menos de 1 s |      menos de 1 s |
| `wrong-id`   |                **60 s** |                **60 s** |      menos de 1 s | **mais de 6 min** | **mais de 6 min** |

Medido em 23 de dezembro de 2026 com `@modelcontextprotocol/sdk` 1.32.3, `@modelcontextprotocol/client` 2.6.0, `@ai-sdk/mcp` 2.0.121, `mcp` 2.4.1 e `fastmcp` 4.2.11, no Node.js 24 e no Python 3.15, menos a `keep-alive`, medida em 26 de dezembro com as mesmas versões dos clientes no Python 3.13. "Mais de 6 min" quer dizer que o cliente ainda estava esperando quando o teste o encerrou. Os programas estão em [examples](https://github.com/marden-melo/hangup/tree/main/examples), e o [workflow Clients](https://github.com/marden-melo/hangup/actions/workflows/clients.yml) roda todos de novo.

[v1]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-v1.js
[v2]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-v2.js
[ai]: https://github.com/marden-melo/hangup/blob/main/examples/ai-sdk.js
[py]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-python.py
[fm]: https://github.com/marden-melo/hangup/blob/main/examples/fastmcp-client.py

<a id="fix"></a>

## Meu agente travou. E agora?

Dê a cada chamada um limite que faça sentido para a ferramenta. Com os limites abaixo, os cinco clientes desistem em cerca de 5 segundos no máximo, em todas as falhas.

```js
// SDK TypeScript v1
await client.callTool(params, undefined, { timeout: 5000 })

// SDK TypeScript v2
await client.callTool(params, { timeout: 5000 })

// AI SDK
await generateText({ model, tools, prompt, timeout: { toolMs: 5000 } })
```

```python
# SDK Python
await client.call_tool("search", {"query": "mcp"}, read_timeout_seconds=5)

# FastMCP
await client.call_tool("search", {"query": "mcp"}, timeout=5)
```

## Ele se recupera?

Desistir é só metade. Com `--times 1`, apenas a primeira chamada quebra e as próximas são respondidas, como quando um servidor reinicia:

```sh
npx hangup --times 1 -- node agent.js
```

Um agente que tenta de novo termina normalmente. Um que quebra mostra o código de saída ao lado da falha e, com `--fail-on-crash`, faz o Hangup terminar com código 1 também. Assim um build pode conferir se o agente se recupera.

## Para não travar de novo

O Hangup termina com código 1 quando o agente ficou travado por mais tempo que `--max`. Assim ele pode reprovar um build:

```yaml
- run: npx hangup --max 5s -- node agent.js
```

Ele termina com código 2 quando não conseguiu testar, por exemplo porque o comando não chamou nenhuma ferramenta ou porque não alcançou o seu `--target`.

No GitHub Actions, `--markdown` coloca o resultado na página da execução:

```yaml
- run: npx hangup --markdown -- node agent.js >> "$GITHUB_STEP_SUMMARY"
```

## Quebre um agente que você mesmo abre

Para um editor, um chat ou qualquer programa que continua rodando:

```sh
npx hangup serve --fault silent --target http://localhost:3000/mcp
```

Cadastre no programa o endereço que aparecer e use normalmente. O Hangup avisa quando uma chamada quebra e quando o programa desiste dela. Nas falhas que fecham a conexão, como `end`, ele só sabe disso se o programa cancelar a chamada, então observe o programa também.

## O seu agente roda em um contêiner

Diga com `--host` como este computador se chama lá dentro e repasse o endereço:

```sh
npx hangup --host host.docker.internal -- docker run --rm -e HANGUP_URL meu-agente
```

No Linux, `host.docker.internal` precisa de `--add-host host.docker.internal:host-gateway` no `docker run`, e o Hangup tem que escutar onde o contêiner alcança, como em `--listen 172.17.0.1`, o endereço comum do Docker. Só use `--listen 0.0.0.0` em uma rede em que você confia: qualquer pessoa nela alcança o Hangup e, por ele, o seu `--target`.

Quando o Hangup para um comando travado, ele para o `docker run`, e não o contêiner, que pode continuar rodando. Procure por ele com `docker ps`.

## Opções

| Opção             | Padrão       |                                                           |
| ----------------- | ------------ | --------------------------------------------------------- |
| `--fault <nome>`  | todas        | Só esta falha. Pode ser repetida                          |
| `--target <url>`  |              | Quebra as chamadas ao seu próprio servidor MCP            |
| `--method <nome>` | `tools/call` | A chamada a quebrar, como `initialize` ou `tools/list`    |
| `--times <n>`     | todas        | Quebra só as primeiras chamadas e responde as próximas    |
| `--max <tempo>`   | `10s`        | Acima disso, está travado                                 |
| `--wait <tempo>`  | `70s`        | Para de medir depois disso. Nunca menos que `--max`       |
| `--fail-on-crash` |              | Termina com 1 também se o comando falhar depois da quebra |
| `--jobs <n>`      | todas        | Comandos ao mesmo tempo. Use 1 se o seu não puder repetir |
| `--host <nome>`   |              | Outro nome deste computador, para um agente em contêiner  |
| `--listen <ip>`   | `127.0.0.1`  | O endereço em que escuta                                  |
| `--port <n>`      | `4870`       | Porta do `hangup serve`                                   |
| `--json`          |              | Mostra o resultado em JSON                                |
| `--markdown`      |              | Mostra o resultado como uma tabela em Markdown            |
| `--verbose`       |              | Mostra o que o seu comando escreveu                       |

Se o seu agente chama um modelo pago, cada execução custa o mesmo que rodar o agente uma vez: são dez no total, ou duas com um único `--fault`. Cada falha que precisa rodar de novo, sozinha, soma mais uma.

## Use nos seus testes

```js
import { startHangup } from 'hangup'

const hangup = await startHangup({ fault: 'silent' })
await assert.rejects(myAgent({ mcpUrl: hangup.url }))
await hangup.close()
```

`runFaults` faz o mesmo que a linha de comando e devolve os resultados.

## Limites

- Precisa do Node.js 22.18 ou mais novo. O seu agente pode ser escrito em qualquer linguagem.
- Cobre MCP por Streamable HTTP. Servidores que rodam por stdio ainda não estão cobertos.
- É testado em macOS, Linux e Windows.

## Como contribuir

Uma falha nova são poucas linhas em um arquivo, e medir outro cliente é um único exemplo. O [CONTRIBUTING.md](https://github.com/marden-melo/hangup/blob/main/CONTRIBUTING.md) mostra como, e as [tarefas para iniciantes](https://github.com/marden-melo/hangup/labels/good%20first%20issue) estão prontas para quem quiser pegar. Pode escrever em português.

## Apoie

O Hangup é grátis e vai continuar grátis. Se ele economizou o seu tempo, você pode [apoiar com qualquer valor](https://link.mercadopago.com.br/hangup) ou dar uma estrela, para mais gente encontrar o projeto.

## Sobre o orelhão

<img src="https://raw.githubusercontent.com/marden-melo/hangup/main/assets/logo.svg" alt="" width="96" align="right">

A arquiteta Chu Ming Silveira projetou o orelhão em 1971 para as ruas brasileiras. Nele, quando a ligação caía, você sabia na hora.

## Licença

[MIT](https://github.com/marden-melo/hangup/blob/main/LICENSE)
