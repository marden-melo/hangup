<img src="https://raw.githubusercontent.com/marden-melo/hangup/main/assets/cover.webp" alt="Um orelhão laranja em uma parede azul, com o fone fora do gancho. A palavra hangup está pintada na parede." width="100%">

# Hangup

O Hangup derruba conexões MCP de propósito e mede quanto tempo o seu agente de IA fica travado.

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

O Hangup roda o comando uma vez sem quebrar nada e depois uma vez para cada falha, todas ao mesmo tempo. O relógio começa quando a chamada da ferramenta quebra e para quando o seu comando termina.

Ele já vem com um pequeno servidor MCP que tem uma ferramenta, `echo`. Para testar com as suas ferramentas, coloque o Hangup na frente do seu servidor. Ele repassa tudo, menos as chamadas que quebra, e essas nunca chegam ao seu servidor:

```sh
npx hangup --target http://localhost:3000/mcp -- node agent.js
```

O comando precisa chamar pelo menos uma ferramenta e terminar sozinho. Funciona com qualquer linguagem, porque só precisa do endereço.

## O que ele quebra

| Falha      | O que acontece                          |
| ---------- | --------------------------------------- |
| `end`      | A resposta termina sem conteúdo         |
| `cut`      | A conexão cai no meio da resposta       |
| `silent`   | A conexão fica aberta e não diz nada    |
| `stall`    | O servidor nunca responde               |
| `reset`    | A conexão é derrubada antes da resposta |
| `http-500` | O servidor falha com erro 500           |
| `bad-json` | A resposta chega pela metade            |
| `wrong-id` | A resposta é de outro pedido            |

## Como os clientes mais usados se saem

Tempo até cada cliente desistir, com as opções padrão:

| Falha      | [SDK oficial v1][v1] | [SDK oficial v2][v2] |     [AI SDK][ai] |
| ---------- | -------------------: | -------------------: | ---------------: |
| `end`      |             **60 s** |             **60 s** |            0,1 s |
| `cut`      |             **60 s** |             **60 s** |            0,2 s |
| `silent`   |             **60 s** |             **60 s** | **mais de 75 s** |
| `stall`    |             **60 s** |             **60 s** | **mais de 75 s** |
| `reset`    |                0,1 s |                0,1 s |            0,1 s |
| `http-500` |                0,1 s |                0,1 s |            0,2 s |
| `bad-json` |                0,1 s |                0,1 s |            0,1 s |
| `wrong-id` |             **60 s** |             **60 s** |            0,1 s |

Medido em 22 de dezembro de 2026 com `@modelcontextprotocol/sdk` 1.32.3, `@modelcontextprotocol/client` 2.6.0 e `@ai-sdk/mcp` 2.0.121 no Node.js 24. O AI SDK ainda estava esperando quando o teste o encerrou aos 75 segundos. Você pode repetir com os arquivos de [examples](https://github.com/marden-melo/hangup/tree/main/examples).

[v1]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-v1.js
[v2]: https://github.com/marden-melo/hangup/blob/main/examples/official-sdk-v2.js
[ai]: https://github.com/marden-melo/hangup/blob/main/examples/ai-sdk.js

## Meu agente travou. E agora?

Dê a cada chamada um limite que faça sentido para a ferramenta. Com os limites abaixo, os três clientes desistem em no máximo 5 segundos, em todas as falhas.

```js
// SDK oficial v1
await client.callTool(params, undefined, { timeout: 5000 })

// SDK oficial v2
await client.callTool(params, { timeout: 5000 })

// AI SDK
await generateText({ model, tools, prompt, timeout: { toolMs: 5000 } })
```

## Para não travar de novo

O Hangup termina com código 1 quando o agente ficou travado por mais tempo que `--max`. Assim ele pode reprovar um build:

```yaml
- run: npx hangup --max 5s -- node agent.js
```

Ele termina com código 2 quando não conseguiu testar, por exemplo porque o comando não chamou nenhuma ferramenta.

## Quebre um agente que você mesmo abre

Para um editor, um chat ou qualquer programa que continua rodando:

```sh
npx hangup serve --fault end --target http://localhost:3000/mcp
```

Cadastre no programa o endereço que aparecer e use normalmente. O Hangup avisa quando uma chamada quebra e quando o programa desiste dela.

## Opções

| Opção             | Padrão       |                                                           |
| ----------------- | ------------ | --------------------------------------------------------- |
| `--fault <nome>`  | todas        | Só esta falha. Pode ser repetida                          |
| `--target <url>`  |              | Quebra as chamadas ao seu próprio servidor MCP            |
| `--method <nome>` | `tools/call` | A chamada a quebrar, como `initialize` ou `tools/list`    |
| `--max <tempo>`   | `10s`        | Acima disso, está travado                                 |
| `--wait <tempo>`  | `70s`        | Para de medir depois disso                                |
| `--jobs <n>`      | todas        | Comandos ao mesmo tempo. Use 1 se o seu não puder repetir |
| `--port <n>`      | `4870`       | Porta do `hangup serve`                                   |
| `--json`          |              | Mostra o resultado em JSON                                |
| `--verbose`       |              | Mostra o que o seu comando escreveu                       |

Se o seu agente chama um modelo pago, cada execução custa o mesmo que rodar o agente uma vez: são nove no total, ou duas com um único `--fault`.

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
- É testado em macOS e Linux. Deve funcionar no Windows, mas ninguém conferiu.

## Como contribuir

Uma falha nova são poucas linhas em um arquivo, e medir outro cliente é um único exemplo. O [CONTRIBUTING.md](https://github.com/marden-melo/hangup/blob/main/CONTRIBUTING.md) mostra como, e as [tarefas para iniciantes](https://github.com/marden-melo/hangup/labels/good%20first%20issue) estão prontas para quem quiser pegar. Pode escrever em português.

## Sobre o orelhão

A arquiteta Chu Ming Silveira projetou o orelhão em 1971 para as ruas brasileiras. Nele, quando a ligação caía, você sabia na hora.

## Licença

[MIT](https://github.com/marden-melo/hangup/blob/main/LICENSE)
