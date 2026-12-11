import { A, Callout, Code, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "AI drafting: providers, self-hosted models, training, privacy and limits",
  description:
    "Set up AI email drafting in Rexo.email: connect OpenAI, Anthropic, Google Gemini, xAI, Mistral, Groq, DeepSeek, OpenRouter, Together, Azure OpenAI or a self-hosted model with Ollama, train it per domain, and control privacy and monthly limits.",
  path: "/docs/ai-drafting",
});

export default function AiDrafting() {
  return (
    <DocPage
      href="/docs/ai-drafting"
      title="AI drafting"
      lede="People can ask for a draft reply, or have their own text improved, shortened or made more formal, in your organisation's tone. It is off until an administrator switches it on for a domain, and it never sends anything by itself."
    >
      <H2 id="how">How it works</H2>
      <P>
        When AI drafting is on for a domain, everyone with a mailbox on that domain sees a row of buttons under the
        message while writing in webmail:
      </P>
      <List
        items={[
          <><strong>Draft with AI</strong>: say what the reply should do, for example &quot;accept politely, ask for Tuesday&quot;, and a draft is written into the message.</>,
          <><strong>Improve</strong>, <strong>Shorter</strong> and <strong>More formal</strong>: rework what you have written. Your signature and the quoted message are left alone.</>,
          <><strong>Saved answers</strong>: insert one of your domain&apos;s prepared answers as it is.</>,
        ]}
      />
      <P>
        The draft appears word by word. Press <strong>Stop</strong> to cancel and get your text back, or{" "}
        <strong>Undo</strong> afterwards to return to what you had. You always read the draft, change what you like and
        press Send yourself: Rexo never sends a message on its own.
      </P>

      <H2 id="setup">Setting it up</H2>
      <List
        ordered
        items={[
          <>In the admin panel, open <strong>AI drafting</strong> and choose <strong>Add provider</strong>. Pick the service, give it a name and paste its API key (or, for a model you run yourself, its address).</>,
          <>Press the plug button next to the provider to <strong>test the connection</strong>. Rexo asks the provider for its list of models, which checks the key without writing anything.</>,
          <>Under <strong>Domains</strong>, open a domain, switch <strong>AI drafting for this domain</strong> on, choose the provider and a model, and save. The model list comes from the provider; the few names Rexo suggests are only suggestions.</>,
          <>Teach it how the domain writes: tone and style, a sign-off, saved answers and a few example replies (see below).</>,
        ]}
      />
      <P>
        The server owner can add providers for every organisation, which the owner pays for. An organisation&apos;s
        administrator can add providers for their own organisation, paid for with their own account. Only the owner
        and the organisation&apos;s administrators can switch AI on, choose its provider and model, or let it learn
        from sent mail. Domain administrators can change the tone, sign-off, saved answers and examples of their
        domains.
      </P>

      <H2 id="providers">Supported providers</H2>
      <P>
        Each provider is a separate company with its own prices and terms. You need an account with the one you
        choose; Rexo adds no fee. The suggested models were checked against each provider&apos;s documentation in
        December 2026. Providers rename and retire models often, so you can always pick any model the provider lists,
        or type a model id yourself.
      </P>
      <Table
        head={["Provider", "What you need", "Suggested models"]}
        rows={[
          ["OpenAI", <>An API key from <A key="a" href="https://platform.openai.com/api-keys">platform.openai.com</A></>, <Mono key="m">gpt-6.2-sol, gpt-6.1-terra</Mono>],
          ["Anthropic (Claude)", <>An API key from <A key="a" href="https://platform.claude.com/settings/keys">platform.claude.com</A></>, <Mono key="m">claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5</Mono>],
          ["Google Gemini", <>An API key from <A key="a" href="https://aistudio.google.com/apikey">Google AI Studio</A></>, <Mono key="m">gemini-3.8-flash, gemini-4-carbon</Mono>],
          ["xAI (Grok)", <>An API key from <A key="a" href="https://console.x.ai">console.x.ai</A></>, <Mono key="m">grok-4.7, grok-4.3</Mono>],
          ["Mistral", <>An API key from <A key="a" href="https://console.mistral.ai/api-keys">console.mistral.ai</A></>, <Mono key="m">mistral-large-latest, mistral-small-latest</Mono>],
          ["Groq", <>An API key from <A key="a" href="https://console.groq.com/keys">console.groq.com</A></>, <Mono key="m">llama-3.3-70b-versatile, openai/gpt-oss-120b</Mono>],
          ["DeepSeek", <>An API key from <A key="a" href="https://platform.deepseek.com/api_keys">platform.deepseek.com</A></>, <Mono key="m">deepseek-v4-pro, deepseek-flash</Mono>],
          ["OpenRouter", <>An API key from <A key="a" href="https://openrouter.ai/settings/keys">openrouter.ai</A>. Model ids name the maker first.</>, <Mono key="m">openai/gpt-5.4, anthropic/claude-sonnet-4.5</Mono>],
          ["Together AI", <>An API key from <A key="a" href="https://api.together.ai/settings/api-keys">together.ai</A></>, <Mono key="m">Qwen/Qwen3.7-Plus</Mono>],
          ["Azure OpenAI", <>Your resource address, such as <Mono key="u">https://your-resource.openai.azure.com/openai/v1/</Mono>, and its key. The model is the name of your deployment.</>, "Your own deployments"],
          ["Self-hosted or other OpenAI-compatible", "The server's address, ending in /v1, and a key only if the server asks for one.", <Mono key="m">llama3.1:8b, qwen3:8b (Ollama)</Mono>],
        ]}
      />
      <P>
        Rexo talks to OpenAI, Anthropic and Google with their official libraries, and to the others through the
        OpenAI-compatible interface each of them documents.
      </P>

      <H2 id="self-hosted">Keeping mail on your own network: Ollama</H2>
      <P>
        With a model you run yourself, mail content goes only to that machine. <A href="https://ollama.com">Ollama</A>{" "}
        is the simplest way to start. On a machine on your network (ideally one with a graphics card), install Ollama,
        then download a model:
      </P>
      <Code label="On the machine that will run the model" copy>{`curl -fsSL https://ollama.com/install.sh | sh
ollama pull llama3.1:8b`}</Code>
      <P>
        Ollama only listens on its own machine by default. To let your Rexo server reach it, make it listen on the
        network, and use your firewall so that only the Rexo server can connect to port 11434:
      </P>
      <Code label="Let Ollama accept connections from the network (systemd)" copy>{`sudo systemctl edit ollama
# add these two lines, save, then:
# [Service]
# Environment="OLLAMA_HOST=0.0.0.0:11434"
sudo systemctl restart ollama`}</Code>
      <P>
        In the admin panel, add a provider of the kind <strong>Self-hosted or other OpenAI-compatible</strong> with
        the address <Mono>http://192.168.1.10:11434/v1</Mono> (the machine&apos;s own address), leave the key empty,
        test it, and choose <Mono>llama3.1:8b</Mono> as the model for a domain.
      </P>
      <Table
        head={["Software", "Usual address"]}
        rows={[
          ["Ollama", <Mono key="1">http://&lt;server&gt;:11434/v1</Mono>],
          ["vLLM", <Mono key="2">http://&lt;server&gt;:8000/v1</Mono>],
          ["LM Studio", <Mono key="3">http://&lt;server&gt;:1234/v1</Mono>],
          ["LocalAI and others", "The OpenAI-compatible address the software documents"],
        ]}
      />
      <Callout title="Private addresses are for the server owner">
        Only the server owner can add a provider on a private network address or over plain http. Providers added by
        an organisation&apos;s administrator must use a public https address, so that nobody can point Rexo at
        services on the server&apos;s own network.
      </Callout>

      <H2 id="training">Teaching it how a domain writes</H2>
      <P>Everything below belongs to one domain. What one domain teaches its assistant is never used for another.</P>
      <Table
        head={["Setting", "What it does"]}
        rows={[
          ["Tone and style", "Plain instructions followed in every draft, for example \"Friendly and brief. Use first names. Never promise a delivery date.\""],
          ["Sign-off", "Drafts end with exactly this text. Leave it empty if people add their own signature in webmail."],
          ["Saved answers", "Answers to questions you get often: prices, opening hours, delivery times. People can insert them directly, and the assistant uses their facts and wording."],
          ["Example replies", "Two to five real replies you are happy with. They teach length, tone and phrasing better than a description. Remove personal details first."],
          ["Learn from sent replies", "Off by default. When on, webmail sends the person's own most recent sent emails (you choose how many, up to 20) with each request, so drafts sound like that person. Only the part they wrote is sent, never quoted messages, and nothing is stored."],
        ]}
      />
      <P>
        These are combined into the instructions in a fixed order, with the domain&apos;s part first. Providers that
        reuse a repeated beginning of a request (prompt caching) can then charge less for it.
      </P>

      <H2 id="privacy">Privacy</H2>
      <P>
        Each domain&apos;s page in the admin panel names the provider its mail goes to, and webmail shows the same
        notice next to the AI buttons. When someone asks for a draft, these are sent to that provider:
      </P>
      <List
        items={[
          "the message being answered (sender, subject and text; very long messages are shortened)",
          "the text the person has written and their instruction",
          "the domain's tone, sign-off, saved answers and example replies",
          "the person's own recent sent emails, only if the domain allows it",
        ]}
      />
      <P>
        Nothing is sent until a person presses one of the buttons. The provider&apos;s own privacy and retention terms
        apply to what it receives; read them before you choose one. Rexo itself keeps no copy of the drafts or of the
        mail sent to the provider: it records only how many drafts each domain asked for and how many tokens they
        used.
      </P>
      <P>
        API keys are stored encrypted with your server&apos;s secret key and are never shown again after saving; the
        admin panel shows only &quot;set, ends in 1234&quot;. Webmail never holds a key: it asks the Rexo API, which
        calls the provider. Every change to providers, domain settings, training and limits is written to the audit
        log.
      </P>

      <H2 id="limits">Limits and costs</H2>
      <P>
        Providers charge by tokens, roughly four characters of text each, counting both what is sent and what is
        written. A typical reply uses a few thousand. To keep costs predictable, every organisation has monthly
        limits, checked on the server before each request:
      </P>
      <List
        items={[
          <>Drafts per month and tokens per month. Until the owner changes them, every organisation may use <strong>1,000 drafts and 2,000,000 tokens</strong> a month.</>,
          <>The owner sets the default for every organisation, and different limits for any organisation, under <strong>Use and limits</strong>. An empty box means no limit.</>,
          "When a limit is reached, people see a message saying so, and drafting starts again on the 1st of the next month (UTC).",
          "Each mailbox can also ask for at most 20 drafts a minute.",
          "A request the provider fails to answer does not count towards the drafts limit.",
        ]}
      />
      <P>
        Use and limits shows the drafts, failed requests and tokens of each organisation and domain, for this month
        or any of the last twelve.
      </P>

      <H2 id="problems">When something goes wrong</H2>
      <Table
        head={["Message", "What to do"]}
        rows={[
          ["The AI provider did not accept the API key", "Check the key with the provider, then paste it again under Providers (change, then save) and test."],
          ["The AI provider is limiting requests right now", "Your account with the provider has reached its own rate limit. Wait a minute; if it keeps happening, raise the limit with the provider."],
          ["The account has no credit or has reached its spending limit", "Add credit or raise the spending limit in your account with the provider."],
          ["The AI provider does not know this model", "Choose another model for the domain. The provider may have retired it, or your key may not have access to it."],
          ["The AI provider could not be reached", "Check that the server can reach the internet (or your own model server), and try again later."],
          ["The AI provider declined to write this", "The provider's safety rules refused the request. Rephrase the instruction, or write that reply yourself."],
          ["This server address is on a private network", "Only the server owner can add a provider on a private address."],
          ["AI drafting is not switched on for your domain", "Ask your administrator to switch it on, or check that the domain's provider still exists."],
        ]}
      />

      <H3 id="api">Through the API</H3>
      <P>
        Everything in the admin panel is also available to API tokens under <Mono>/api/v1/ai</Mono>: providers (
        <Mono>/ai/providers</Mono>, with <Mono>/test</Mono> and <Mono>/models</Mono>), domain settings (
        <Mono>/ai/domains/:id</Mono>), saved answers and examples, limits (<Mono>/ai/limits</Mono>) and use (
        <Mono>/ai/usage</Mono>). See the <A href="/docs/api">API reference</A> for authentication and errors.
      </P>
    </DocPage>
  );
}
