import { useState } from "react";
import { Copy } from "./copy.tsx";

export const DISCOVER_PROMPT =
  "Check my Bud connection, then explain what you can do to help me focus. Show me my devices and suggest one small first step. Don’t start a block until I choose it.";

// Shared by the download page and the signed-in assistant view.
export function ConnectionSteps() {
  const [client, setClient] = useState("Claude"),
    url = location.origin + "/mcp";
  return (
    <div className="connection-steps">
      <div className="choices" aria-label="Your assistant">
        {["Claude", "ChatGPT", "Other agents"].map((name) => (
          <button
            key={name}
            type="button"
            className={client === name ? "small" : "secondary small"}
            aria-pressed={client === name}
            onClick={() => setClient(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="field mcp-address">
        <span>Connection URL</span>
        <code>{url}</code>
        <Copy value={url} label="Copy URL" />
      </div>
      {client === "Claude" ? (
        <>
          <ol>
            <li>
              Open{" "}
              <a
                href="https://claude.ai/customize/connectors"
                target="_blank"
                rel="noreferrer"
              >
                Claude → Customize → Connectors
              </a>
              . Choose <strong>Add → Add custom connector</strong>.
            </li>
            <li>
              Name it <strong>Bud</strong>, paste the URL above and continue
              with the detected OAuth sign-in.
            </li>
            <li>
              Sign in to Bud and choose{" "}
              <strong>Allow scheduling and coaching</strong>. Add Bud to your
              chat using <strong>+ → Connectors</strong>.
            </li>
          </ol>
          <p className="muted small">
            Workspace accounts may need an admin to add it.{" "}
            <a
              href="https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp"
              target="_blank"
              rel="noreferrer"
            >
              Claude’s current guide ↗
            </a>
          </p>
        </>
      ) : client === "ChatGPT" ? (
        <>
          <ol>
            <li>
              Open <strong>Plugins → Add custom MCP server</strong> in ChatGPT
              or Codex. If your account still shows the earlier Apps interface,
              use <strong>Settings → Apps → Create app</strong>; this may
              require Developer mode under Advanced settings.
            </li>
            <li>
              Name the connection <strong>Bud Focus</strong>, paste the URL
              above and choose <strong>OAuth</strong>.
            </li>
            <li>
              Sign in to Bud and choose{" "}
              <strong>Allow scheduling and coaching</strong>. Finish creating
              the app, then select Bud in your chat’s tools.
            </li>
          </ol>
          <p className="muted small">
            Custom apps and actions depend on your account and workspace. Set
            this up on the web; phone support varies. If the option is missing,
            use Bud’s dashboard or another assistant you already have.{" "}
            <a
              href="https://developers.openai.com/plugins/quickstart"
              target="_blank"
              rel="noreferrer"
            >
              ChatGPT’s current guide ↗
            </a>
          </p>
        </>
      ) : (
        <>
          <ol>
            <li>
              In your agent’s connection settings, add a{" "}
              <strong>remote MCP server</strong> using the URL above.
            </li>
            <li>
              Choose <strong>Streamable HTTP</strong> and <strong>OAuth</strong>{" "}
              if asked. Complete Bud’s sign-in and choose{" "}
              <strong>Allow scheduling and coaching</strong>.
            </li>
            <li>
              Enable Bud’s tools in your conversation. Ask the agent to check
              its Bud connection.
            </li>
          </ol>
          <p className="muted small">
            Works with clients that support remote MCP and OAuth. A read-only
            connection can check focus, but cannot change blocks.
          </p>
          <p className="muted small">
            <a
              href="https://docs.x.ai/grok/connectors"
              target="_blank"
              rel="noreferrer"
            >
              Grok
            </a>{" "}
            documents custom MCP connections.{" "}
            <a
              href="https://support.google.com/gemini/answer/17209137?hl=en"
              target="_blank"
              rel="noreferrer"
            >
              Gemini
            </a>{" "}
            offers them to eligible US accounts using English. Bud has not yet
            been tested in these clients; verify the connection and a harmless
            profile before using them to schedule focus.
          </p>
        </>
      )}
    </div>
  );
}
