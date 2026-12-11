<p align="center">
  <img src="apps/desktop/build/icon-win.png" width="112" alt="Logo do VeroClip">
</p>

<h1 align="center">VeroClip</h1>

<p align="center">
  <strong>Transforme vídeos longos em cortes verticais curtos, no seu próprio computador.</strong><br>
  Gratuito e de código aberto. Sem assinatura, sem marca d'água, e o seu vídeo fica no seu computador.
</p>

<p align="center">
  <a href="https://veroclip.com/pt-br/"><strong>veroclip.com</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/pre%C3%A7o-gr%C3%A1tis-2ea44f" alt="Preço: grátis">
  <img src="https://img.shields.io/badge/licen%C3%A7a-AGPL--3.0-blue" alt="Licença: AGPL-3.0">
  <img src="https://img.shields.io/badge/plataformas-Windows%20%7C%20macOS-555" alt="Plataformas: Windows e macOS">
  <img src="https://img.shields.io/badge/status-pr%C3%A9via-orange" alt="Status: prévia">
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Português (Brasil)</strong>
</p>

O VeroClip é um app de desktop gratuito e de código aberto para Windows e macOS. Ele transforma podcasts, entrevistas e palestras em cortes verticais curtos: encontra os melhores momentos com IA, reenquadra o vídeo de 16:9 para 9:16 em torno das pessoas na tela, adiciona legendas animadas palavra por palavra e exporta arquivos prontos para postar. Você pode ajustar qualquer corte no editor: aparar clicando nas frases da transcrição, mudar o enquadramento por trecho e trocar o estilo das legendas.

O trabalho pesado com o vídeo roda no seu computador, e é por isso que o VeroClip pode ser gratuito e sem limites. As duas etapas de IA, a transcrição e a busca de cortes, usam as suas próprias chaves de API e custam cerca de 10 centavos de dólar por hora de vídeo com a configuração que recomendamos. Num computador recente, você também pode rodá-las localmente, de graça.

https://github.com/user-attachments/assets/f7da3809-55f9-41a5-8633-8e026d940ad6

> **Status: prévia (0.1).** O app funciona do início ao fim, mas ainda está no começo, então espere algumas arestas. Baixe na [versão mais recente](../../releases/latest) ([como instalar](#instalar)) e relate problemas nas [issues](../../issues).

## Por que o VeroClip

|  | **VeroClip** | OpusClip | Klap |
|---|---|---|---|
| **Preço** | App grátis; a IA custa centavos, cobrados na sua própria conta | Starter US$ 15/mês, Pro US$ 29/mês | Basic US$ 29/mês, Pro US$ 79, Pro+ US$ 189 |
| **Sem pagar** | Tudo, com IA local | Um plano gratuito com marca d'água; os cortes são apagados depois de 3 dias | Um teste com 1 vídeo; baixar exige um plano pago |
| **Limites** | Nenhum | Minutos de vídeo por mês | Cortes por mês, vídeos de até 3 horas |
| **Seu vídeo** | Nunca sai do seu computador | Enviado aos servidores deles | Enviado aos servidores deles |
| **Conta** | Nenhuma | Obrigatória | Obrigatória |
| **Modelo de IA** | Você escolhe: OpenAI, Anthropic, Google, OpenRouter ou um modelo local | O deles | O deles |
| **Funciona offline** | Sim, com um modelo local | Não | Não |
| **Código-fonte** | Aberto (AGPL-3.0) | Fechado | Fechado |

## Quanto você paga

O app não custa nada. Reenquadramento, legendas e exportação, a parte cara de uma ferramenta de cortes, rodam no seu computador. As etapas de IA, a transcrição e a busca de cortes, usam as suas próprias chaves de API: quem cobra são os seus provedores, na sua própria conta, e o valor fica em centavos. Você também pode rodá-las no seu computador, de graça.

| Vídeo por mês | VeroClip, configuração recomendada | VeroClip, tudo no seu computador | OpusClip | Klap |
|---|---|---|---|---|
| 2 horas | **US$ 0,26** | US$ 0 | US$ 15 (Starter) | US$ 29 (Basic) |
| 5 horas | **US$ 0,65** | US$ 0 | US$ 29 (Pro) | US$ 29 (Basic) |
| 10 horas | **US$ 1,30** | US$ 0 | US$ 58 (Pro, 2 pacotes) | US$ 29 (Basic) |
| 20 horas | **US$ 2,60** | US$ 0 | US$ 116 (Pro, 4 pacotes) | US$ 79 (Pro) |
| 40 horas | **US$ 5,20** | US$ 0 | US$ 232 (Pro, 8 pacotes) | US$ 189 (Pro+) |

A configuração recomendada usa a Groq para a transcrição e o gpt-6.1-sol da OpenAI para encontrar os cortes. A tabela conta o plano pago da Groq; no plano gratuito, a transcrição não custa nada, dentro dos limites dele. Com 20 horas por mês, o OpusClip custa US$ 1.392 por ano e o Klap, US$ 948. O VeroClip custa cerca de US$ 31 com a configuração recomendada, cerca de US$ 53 com a mais cara (o modelo mais avançado da Anthropic, o Claude Opus 5.5, com o plano pago da Groq) e nada se tudo rodar no seu computador. Mesmo no plano anual, pela metade do preço, OpusClip e Klap custam pelo menos seis vezes mais que a configuração mais cara do VeroClip.

### Escolha sua configuração

**Recomendamos IA na nuvem para as duas etapas:** a Groq para a transcrição e um modelo hospedado, como o gpt-6.1-sol da OpenAI, para encontrar os cortes. É rápido em qualquer computador, encontra os melhores cortes e custa centavos. O plano gratuito da Groq não pede cartão, então você pode começar sem pagar nada pela transcrição.

**Num computador recente, rodar localmente também funciona bem.** A transcrição no seu computador leva cerca de 2 a 3 minutos por hora de vídeo num notebook com Apple M5, então você pode dispensar a Groq e manter o áudio no seu computador. Em computadores mais antigos, ela é bem mais lenta: cerca de 25 minutos por hora de vídeo num notebook com um Ryzen 5 de 2019 e 8 GB de RAM, onde a Groq leva cerca de um minuto.

| Transcrição | Busca de cortes | Por hora de vídeo | 20 horas de vídeo por mês |
|---|---|---|---|
| Groq, plano gratuito | OpenAI gpt-6.1-sol (recomendado) | cerca de US$ 0,09 | cerca de US$ 1,80 |
| Groq, plano pago | OpenAI gpt-6.1-sol | cerca de US$ 0,13 | cerca de US$ 2,60 |
| No seu computador | OpenAI gpt-6.1-sol | cerca de US$ 0,09 | cerca de US$ 1,80 |
| No seu computador | Claude Haiku 5.5 | menos de US$ 0,01 | cerca de US$ 0,10 |
| No seu computador | Modelo local (Ollama) | **US$ 0** | **US$ 0** |
| Groq, plano pago | Claude Opus 5.5 | cerca de US$ 0,22 | cerca de US$ 4,40 |

Um modelo local para a busca de cortes não custa nada e mantém até a transcrição no seu computador, mas é mais lento e encontra cortes mais fracos. Em três dos nossos vídeos de teste, o `qwen3.5:4b`, modelo sugerido para o Ollama (ele roda num notebook com 8 GB de RAM), tirou 2,7 de 5 com o nosso juiz de IA, contra 3,5 do gpt-6.1-sol, e encontrou menos dos momentos que o juiz procura. Levou cerca de 7 minutos por hora de vídeo num notebook com Apple M5, e leva mais em computadores modestos. Num computador com mais memória, você pode usar um modelo local maior.

<sub>Os números do **VeroClip** são estimativas. A contagem de tokens foi medida no nosso conjunto de teste de qualidade dos cortes (16 vídeos, cerca de 20 horas): cerca de 28.000 tokens de entrada e 3.400 de saída por hora de vídeo. Os preços são os de tabela de cada provedor em novembro de 2026: gpt-6.1-sol da OpenAI US$ 2 / US$ 10, Claude Haiku 5.5 US$ 0,10 / US$ 0,50 e Opus 5.5 US$ 4 / US$ 20 por milhão de tokens de entrada / saída; transcrição da Groq a US$ 0,04 por hora de áudio. Nesse conjunto de teste, a busca de cortes com o gpt-6.1-sol custou cerca de US$ 0,11 por vídeo, de acordo com essas estimativas. O plano gratuito da Groq não pede cartão e tem limites por hora e por dia; num vídeo longo, o app transcreve parte dele no seu computador enquanto os limites se renovam. Cada modelo conta tokens de um jeito um pouco diferente, e os preços mudam. Os tempos de transcrição local foram medidos com o NVIDIA Parakeet; o do notebook mais antigo é uma estimativa a partir de um vídeo de 2,5 horas.<br>
Os números do **OpusClip** usam os preços mensais ([opus.pro/pricing](https://www.opus.pro/pricing): Starter US$ 15, Pro US$ 29) e a central de ajuda ([como os créditos são consumidos](https://help.opus.pro/docs/article/how-are-credits-consumed), em inglês): o processamento custa 1 crédito por minuto do vídeo original; o Starter inclui 150 créditos por mês e o Pro, 300 créditos por mês por pacote, com mais pacotes disponíveis. Cada linha usa a mais barata dessas opções, supondo que cada pacote Pro extra custe o preço do Pro. Ficaram de fora: um plano Max vendido pelo Agent Opus, créditos avulsos (sem preço publicado) e o plano anual, que segundo a central de ajuda custa menos por crédito. Nada disso deixaria o OpusClip mais barato que o VeroClip nesses volumes.<br>
Os números do **Klap** usam os preços mensais ([klap.app/pricing](https://klap.app/pricing)): Basic US$ 29 por 100 cortes por mês, Pro US$ 79 por 300 e Pro+ US$ 189 por 1.000, ou metade disso no plano anual. O Klap conta os cortes que faz, não a duração do vídeo, então a tabela supõe 10 cortes por hora de vídeo. A busca de cortes do VeroClip encontrou em média cerca de 13 no nosso conjunto de teste.<br>
Verificado em 05/12/2026. OpusClip e Klap são marcas de seus respectivos donos.</sub>

## Como funciona

1. **Importe** um arquivo de vídeo, ou cole um link.
2. **Transcreva** em qualquer um de 25 idiomas europeus, entre eles português, inglês e espanhol: na nuvem, com a sua própria chave da Groq, rápido em qualquer computador, ou no seu computador, com o NVIDIA Parakeet, que é rápido em máquinas recentes.
3. **Encontre os cortes** com o modelo de IA que preferir: OpenAI, Anthropic, Google, OpenRouter ou qualquer endpoint compatível com a OpenAI, com a sua própria chave de API, ou um modelo local pelo Ollama.
4. **Reenquadre** cada corte a partir das trocas de câmera e da posição dos rostos: uma pessoa, as duas pessoas no mesmo enquadramento, tela dividida, ou o quadro inteiro sobre um fundo desfocado.
5. **Edite e exporte** em 9:16, 1:1 ou 4:5, com os codificadores de vídeo por hardware.

A interface está disponível em inglês e em português do Brasil.

## Privacidade

O seu vídeo nunca sai do seu computador: reenquadramento, legendas e exportação rodam nele. Não existe conta nem servidor do VeroClip. O que mais é enviado depende da configuração que você escolher:

- **A busca de cortes** envia só o texto da transcrição, nunca o vídeo, para o provedor de IA que você escolher, com a sua própria chave. Com o Ollama, nada sai do seu computador.
- **A transcrição na nuvem** envia o áudio, nunca o vídeo, para a Groq, com a sua própria chave. Ela fica desligada até você escolher a Groq em Configurações → Transcrição e adicionar a sua chave; até lá, a transcrição roda no seu computador.
- **Suas chaves de API** ficam no seu computador, na pasta de dados do VeroClip. No Windows, o próprio Windows as criptografa; no macOS, ficam num arquivo que só a sua conta de usuário pode ler.
- **Os logs** ficam no seu computador, sem o seu nome de usuário, nomes de arquivo, transcrições e chaves. "Exportar diagnóstico", nas Configurações, salva os logs num arquivo que você pode anexar a um relato de problema.

## Importar de um link

A importação de links usa o [yt-dlp](https://github.com/yt-dlp/yt-dlp) e o [Deno](https://deno.com), que não fazem parte do instalador. Na primeira vez que você importa um link, o VeroClip oferece baixá-los das páginas oficiais de lançamento (cerca de 70–95 MB, uma vez só), confere os arquivos e os guarda na sua pasta de dados. Em Configurações → Importar de link, você pode atualizá-los ou removê-los.

Só importe vídeos que você tem o direito de usar: seu próprio conteúdo, ou conteúdo cujo dono permita. Os termos de alguns sites não permitem baixar vídeos. O app pede que você confirme isso antes da primeira importação de link.

## Instalar

Baixe o instalador do seu sistema na [versão mais recente](../../releases/latest):

| Sistema | Arquivo |
|---|---|
| macOS com Apple Silicon (M1 ou mais novo) | `VeroClip-<versão>-mac-arm64.dmg` |
| Windows 10 ou 11, 64 bits | `VeroClip-<versão>-win-x64-setup.exe` |

Ainda não há versão para Macs com Intel.

Estas versões ainda não são assinadas, então o sistema avisa na primeira vez que você abre o VeroClip:

- **macOS:** abra o DMG, arraste o VeroClip para Aplicativos e abra o app. Quando o macOS disser que não conseguiu verificar o app, feche o aviso. Depois abra **Ajustes do Sistema → Privacidade e Segurança**, role até a mensagem sobre o VeroClip, clique em **Abrir Mesmo Assim** e confirme.
- **Windows:** rode o instalador. Se aparecer "O Windows protegeu o computador", clique em **Mais informações** e depois em **Executar assim mesmo**.

Na primeira vez, o VeroClip baixa os modelos de fala (cerca de 670 MB). Cada versão traz o arquivo `SHA256SUMS.txt`, com o checksum SHA-256 de cada arquivo.

## Compilar a partir do código-fonte

Você precisa do Node.js 24 ou mais recente e do pnpm 11.

```sh
pnpm install

# ffmpeg (gravado em apps/desktop/resources/bin/, que o git ignora)
bash scripts/ffmpeg/build-macos.sh       # macOS: compila um ffmpeg LGPL (precisa de meson, ninja e nasm)
bash scripts/ffmpeg/build-windows.sh     # Windows: compilação cruzada no macOS, Linux ou WSL (precisa do MinGW-w64)

pnpm dev                                 # roda o app, recarregando a cada mudança
```

O app baixa os modelos de fala na primeira execução, e o complemento de importação de links na primeira vez que você importa um link (`pnpm cli link-tools install` faz isso pela linha de comando).

Outros comandos:

| Comando | O que faz |
|---|---|
| `pnpm test` | Testes de unidade (Vitest) |
| `pnpm lint` | Biome e TypeScript |
| `pnpm e2e` | Testes de ponta a ponta (Playwright para Electron) |
| `pnpm screenshots` | Todas as telas em 360, 768 e 1280 px, nos temas claro e escuro, em inglês e português |
| `pnpm cli help` | O pipeline pela linha de comando, uma etapa por vez, para desenvolvimento |
| `pnpm package` | Gera um instalador |

## Estrutura do repositório

| Caminho | O que é |
|---|---|
| `apps/desktop` | O app Electron: processo principal (pipeline, armazenamento, ffmpeg, transcrição), ponte de preload, interface em React |
| `apps/website` | O site, [veroclip.com](https://veroclip.com/pt-br/): HTML e CSS simples, em inglês e português |
| `packages/core` | Tipos compartilhados e lógica pura: mapeamento de tempo, cálculo do enquadramento, o planejador de layouts |
| `packages/clip-finder` | O prompt da busca de cortes, o pós-processamento, os presets de modelos e a avaliação de qualidade |
| `packages/captions` | Os modelos de legenda, o gerador de legendas ASS e as fontes incluídas |
| `packages/i18n` | Os textos em inglês e português |
| `plans/` | A especificação, o registro de decisões e as notas de pesquisa, em inglês. Comece por [plans/README.md](plans/README.md) |
| `fixtures/` | Pequenos vídeos sintéticos de teste |

## Como contribuir

Relatos de problemas, ideias e pull requests são bem-vindos, em português ou em inglês. Para relatar um problema, anexe o arquivo gerado em Configurações → "Exportar diagnóstico", que não contém vídeos, transcrições nem chaves.

- [CONTRIBUTING.md](CONTRIBUTING.md) (em inglês): como relatar um problema, compilar e testar, as regras do projeto e a licença das contribuições (AGPL, sem CLA).
- [SECURITY.md](SECURITY.md) (em inglês): como relatar uma vulnerabilidade de forma privada.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) (em inglês): o Contributor Covenant.

As decisões de design ficam registradas em [plans/DECISIONS.md](plans/DECISIONS.md), em inglês. Leia a entrada correspondente antes de propor mudar algo marcado como decidido.

## Licença

Copyright © 2026 os colaboradores do VeroClip.

O VeroClip é software livre: você pode redistribuí-lo e/ou modificá-lo sob os termos da GNU Affero General Public License, conforme publicada pela Free Software Foundation, na versão 3 da licença ou (a seu critério) em qualquer versão posterior. Veja o arquivo [LICENSE](LICENSE), em inglês.

O VeroClip inclui softwares de terceiros sob as respectivas licenças, listados no app em Configurações → Sobre e licenças, onde "Abrir todos os textos de licença" mostra cada licença completa. Cada versão traz anexados os códigos-fonte exatos do código de terceiros usado nela. Em especial, ele roda o [FFmpeg](https://ffmpeg.org) como um programa separado, compilado sem partes GPL ou não livres e licenciado sob a LGPL.
