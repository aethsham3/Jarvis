import HeaderTools from "./HeaderTools";
/* HudApp.jsx — the Zero-UI photonic home (owner design, 2026-12-23): pitch-black
   obsidian, smoked titanium glass, and one centrepiece — the liquid-aurora photonic
   ribbon (PhotonicRibbon.jsx), horizontal on PC, vertical on Android, its motion
   showing the voice state. No chat bubbles, corner cards, tool bars or mascots on
   the main screen: menus live in the left ☰ / phone top bar, chat in the right-edge
   CHAT drawer (380px) / full-height sheet, cards in a menu-opened overlay, and one
   floating pill dock at the bottom with the 38px pulse button. App owns every
   open/collapse state so JARVIS can drive the screen by voice; `screen` (Customize)
   still holds density and which cards show, and in what order. */

import { useState, useEffect, useCallback, useRef } from "react";
import { IS_MOBILE } from "../hooks/useAssistant";
import "./hud.css";
import "./home.css";
import "./ironman.css";
import "./responsive.css";
import "./photonic.css";
import PhotonicRibbon from "./PhotonicRibbon";
import { ribbonLabel } from "./photonicRibbonState";
import { onVoiceState } from "../brain/platform/elevenTts";
import Icon from "../components/Icon";
import { DEFAULT_TELEMETRY } from "./hudConstants";
import {
  SystemWidget,
  PowerWidget,
  AgendaWidget,
  WeatherWidget,
  NetworkWidget,
  LogWidget,
} from "./widgets";
import { readinessRows, runRoutine, wakeActive } from "./homeData";
import { isOffline } from "../brain/tools/httpClient";
import { androidPlatform } from "../brain/platform";
import PhoneHome, { Composer } from "./PhoneHome";
import WaitingWidget from "./WaitingWidget";
import { useCompanionSync } from "../pet/usePet";
import { listRoutines } from "../brain/schedule/routines";
import {
  SkillsOverlay,
  CapabilitiesOverlay,
  PowerOverlay,
  MemoryOverlay,
  ChatOverlay,
  AgentRow,
} from "./HudPanels";
import { agentById } from "../brain/agents";
import { onlyVisual, stripMarkdownForSpeech } from "../brain/formatting";
import { DEFAULT_LOOK, panelShown } from "../brain/mobile/screenConfig";
import AppControlGuide from "../components/AppControlGuide";

const STATUS_TEXT = {
  idle: ["Standing by", "Say “Hey Jarvis”, or tap the core."],
  listening: ["Listening…", "Go ahead. Tap the core to cancel."],
  thinking: ["Thinking…", "Tap the core to stop."],
  speaking: ["Speaking", "Tap the core to stop, or just cut in."],
  working: ["Working on it…", "Tap the core to stop."],
  interrupted: ["Interrupted", "Listening to you instead."],
};

// Ones that run at once with no AI model, no key and no app control (directCommands.ts),
// so a first tap works on a fresh install.
const STARTERS = ["Turn on the flashlight", "Set a timer for 5 minutes", "Open YouTube"];

const plain = (text) => stripMarkdownForSpeech(text || "").replace(/\s+/g, " ");

/* The ask box: a message goes straight to JARVIS and the reply appears above it. */
function AskBar({ onSend, onWarm, onListen, status, placeholder }) {
  const [text, setText] = useState("");
  const submit = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText("");
    // Not sent (JARVIS is still working on the last request): the words come back.
    void Promise.resolve(onSend(t)).then((sent) => {
      if (sent === false) setText((now) => now || t);
    });
  };
  return (
    <form className="ask" onSubmit={submit}>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={onWarm}
        placeholder={placeholder}
        aria-label="Ask JARVIS"
        enterKeyHint="send"
      />
      <PulseButton
        status={status}
        onClick={onListen}
        label={status === "listening" ? "Stop and send" : "Talk"}
      />
      <button
        type="submit"
        className="ask-btn ask-btn--send"
        disabled={!text.trim()}
        aria-label="Send"
      >
        <Icon name="send" size={17} />
      </button>
    </form>
  );
}

/* The 38px platinum-cyan-sapphire pulse button: talk / send-now, in both docks.
   Same contract the orb had in the Composer ({status, onClick, label}). */
export function PulseButton({ status = "idle", onClick, label }) {
  return (
    <button
      type="button"
      className="ph-pulse"
      data-voice-state={status}
      onClick={onClick}
      aria-label={label}
    >
      <span className="ph-pulse-bars" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
    </button>
  );
}

const NAV = [
  { id: "chat", label: "Chat", icon: "chat" },
  { id: "memory", label: "Memory", icon: "memory" },
  { id: "skills", label: "Skills", icon: "skills" },
  { id: "caps", label: IS_MOBILE ? "Ideas" : "Capabilities", icon: "caps" },
];

export function JarvisHUD({
  config,
  screen, // home-screen look & layout (see the header comment)
  onOpenHandsFree,
  toolbar, // the quick controls (App owns their state)
  // live data
  status = "idle",
  activeTask, // a running task {goal}, if any
  telemetry,
  weather,
  netInfo,
  schedule,
  messages = [],
  commands = [],
  onClearCommands,
  recordings = {},
  allowedDirs = [],
  // collapsible data-panel state (controlled by App so JARVIS can toggle them)
  panels = {},
  onTogglePanel,
  // overlays (App owns these so JARVIS can drive them too)
  chatOpen,
  setChatOpen,
  skillsOpen,
  setSkillsOpen,
  capsOpen,
  setCapsOpen,
  powerOpen,
  setPowerOpen,
  memoryOpen,
  setMemoryOpen,
  // memory view
  memory,
  onRemember,
  onForget,
  onEditFact,
  onClearCategory,
  onMemoryChanged,
  // handlers
  onSend,
  onWarm,
  onStop,
  onOpenTasks,
  onStopTask,
  onReset,
  onUpload,
  runAction,
  onSaveDirs,
  onNotify,
  // conversation history ("Recents")
  conversations = [],
  onNewChat,
  onOpenConversation,
  onDeleteConversation,
  onRefreshConversations,
  onClearConversations,
  // phone: the Status card's sources, and where its rows lead
  sysInfo,
  appControlOn,
  // Blip's status light and privacy indicator (src/pet/): the gesture camera, a phone
  // task reading another app, and how long every model is resting (a function)
  pcConfig,
  pcState,
  tvConfig,
  onOpenSettings,
  onOpenRemote,
  onListen,
  conversationMode,
  onConversationMode,
  searchNext,
  onSearchNext,
  activeAgent,
  onPickAgent,
  onToggleAgents,
  // a sheet, Settings or setup is over the home: the WebGL views stop drawing
  covered = false,
}) {
  const c = config;
  const d = telemetry || DEFAULT_TELEMETRY;
  const closeMemory = useCallback(() => setMemoryOpen(false), [setMemoryOpen]);
  const mainRef = useRef(null);
  // A Capabilities example on its way into the chat box. `n` makes tapping the same
  // example twice count as a new prefill.
  const [prefill, setPrefill] = useState(null);
  const [guideOpen, setGuideOpen] = useState(false); // AppControlGuide
  const [menuOpen, setMenuOpen] = useState(false); // Zero-UI left menu (desktop)
  const [cardsOpen, setCardsOpen] = useState(false); // corner cards, only when asked
  const [voiceInterrupted, setVoiceInterrupted] = useState(false);
  useEffect(() => onVoiceState((v) => setVoiceInterrupted(v === "interrupted")), []);
  // Recent chats, asked for from the home: the chat sheet opens on its history list.
  // `n` makes a second ask count after the list was left.
  const [historyAsk, setHistoryAsk] = useState(null);
  const openHistory = useCallback(() => {
    onRefreshConversations?.();
    setHistoryAsk((prev) => ({ n: (prev?.n ?? 0) + 1 }));
    setChatOpen(true);
  }, [onRefreshConversations, setChatOpen]);
  const tryExample = useCallback(
    (text) => {
      setPrefill((prev) => ({ text, n: (prev?.n ?? 0) + 1 }));
      setCapsOpen(false);
      setChatOpen(true);
    },
    [setCapsOpen, setChatOpen],
  );

  const p = (k, def = true) => (panels[k] === undefined ? def : panels[k]);
  const tog = (k) => (v) => onTogglePanel && onTogglePanel(k, v);

  // Screen config: the look, then the layout (visibility + order + density).
  const sc = screen || {};
  const vis = sc.panels || {};
  const order = sc.order || {
    left: ["system", "power", "agenda"],
    right: ["weather", "network", "terminal"],
  };
  const background = sc.background || DEFAULT_LOOK.background;
  const density = sc.density || "normal";
  const rings = sc.gauges === "rings";
  const agentMode = Boolean(sysInfo?.agent_mode);
  const lookStyle = {
    "--ac": c.accent,
    "--ac2": c.accent2,
    "--h-r": `${sc.corners ?? 14}px`,
    "--glow": (sc.glow ?? 40) / 100,
    // the store only keeps a base64 image data: URL, so it can't break out of url("")
    ...(background === "image" && sc.image ? { "--bg-img": `url("${sc.image}")` } : {}),
  };
  const shown = (key) => (IS_MOBILE ? panelShown(vis, key) : vis[key] !== false);

  const CARDS = {
    system: (
      <SystemWidget
        key="system"
        d={d}
        live={!!telemetry}
        open={p("system")}
        onToggle={tog("system")}
        rings={rings}
      />
    ),
    power: (
      <PowerWidget key="power" d={d} open={p("power")} onToggle={tog("power")} rings={rings} />
    ),
    agenda: (
      <AgendaWidget
        key="agenda"
        items={schedule}
        open={p("agenda")}
        onToggle={tog("agenda")}
        runAction={runAction}
      />
    ),
    weather: (
      <WeatherWidget
        key="weather"
        weather={weather}
        open={p("weather")}
        onToggle={tog("weather")}
        onOpenLocation={() => onOpenSettings("location")}
      />
    ),
    network: (
      <NetworkWidget
        key="network"
        d={d}
        live={!!telemetry}
        netInfo={netInfo}
        open={p("network")}
        onToggle={tog("network")}
      />
    ),
    terminal: (
      <LogWidget
        key="terminal"
        commands={commands}
        onClear={onClearCommands}
        open={p("terminal", false)}
        onToggle={tog("terminal")}
      />
    ),
  };
  const column = (side) =>
    (order[side] || [])
      .filter(shown)
      // the phone home says the weather and the next agenda item in words
      .filter((k) => !(IS_MOBILE && (k === "weather" || k === "agenda")))
      .map(
        (k) =>
          CARDS[k] && (
            <div key={k} data-gesture-card={k} style={{ display: "contents" }}>
              {CARDS[k]}
            </div>
          ),
      )
      .filter(Boolean);

  // A task from the PC or the operator runs without a turn of its own, so the status
  // can be idle while it works: the running task still says what JARVIS is doing.
  const baseStatus = status === "idle" && activeTask ? "working" : status;
  const shownStatus = voiceInterrupted ? "interrupted" : baseStatus;
  // The same Blip beside the STOP during a phone task (CompanionOverlay.kt).
  useCompanionSync(c.accent, IS_MOBILE);
  const [title, hint] = STATUS_TEXT[shownStatus] || STATUS_TEXT.idle;
  const busy = shownStatus !== "idle" && shownStatus !== "listening";
  const lastReplyAt = messages.map((m) => m.role === "jarvis").lastIndexOf(true);
  const lastReply = lastReplyAt >= 0 ? messages[lastReplyAt] : null;
  const lastAsk = messages
    .slice(0, lastReplyAt >= 0 ? lastReplyAt : messages.length)
    .reverse()
    .find((m) => m.role === "user");
  const replyText = lastReply ? plain(lastReply.text) : "";
  const replyExtras = lastReply?.actions?.length || 0;
  const openNav = {
    chat: [chatOpen, () => setChatOpen(true)],
    memory: [memoryOpen, () => setMemoryOpen(true)],
    skills: [skillsOpen, () => setSkillsOpen(true)],
    caps: [capsOpen, () => setCapsOpen(true)],
  };
  const ask = (t) => {
    const sent = onSend(t);
    mainRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    return sent;
  };
  const agentPlaceholder =
    agentMode && activeAgent !== "auto" ? `Ask the ${agentById(activeAgent).name} agent…` : "";
  const agentRow = agentMode && (
    <AgentRow active={activeAgent} pcPaired={Boolean(pcConfig?.host)} onPick={onPickAgent} />
  );

  const coreButton = (vertical) => (
    <button
      type="button"
      className="ph-ribbon-btn"
      onClick={busy ? onStop : onListen}
      aria-label={busy ? "Stop" : "Talk to JARVIS"}
    >
      <PhotonicRibbon status={shownStatus} vertical={vertical} paused={covered} />
    </button>
  );

  return (
    <div
      className={`hud home home--photonic home--${density}${IS_MOBILE ? " home--phone" : ""}`}
      style={lookStyle}
      data-voice-state={shownStatus}
    >
      <header className="home-top">
        <div className="ph-menu-wrap">
          <button
            type="button"
            className="ph-icon-btn ph-glass"
            aria-label="Open menu"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            onClick={() => {
              onRefreshConversations?.();
              setMenuOpen(!menuOpen);
            }}
          >
            <Icon name="menu" size={19} />
          </button>
        </div>
        <div className="ph-top-pill ph-glass" role="status">
          <span className="ph-live-dot" aria-hidden="true" />
          <span className="ph-mono-label">
            J.A.R.V.I.S. <span className="ph-pill-state">// CORE ACTIVE · SYSTEM STABLE</span>
          </span>
        </div>
        <HeaderTools direct={IS_MOBILE}>{toolbar}</HeaderTools>
      </header>
      {/* Hamburger drawer (ChatGPT style): New Chat, the old chats, then the
          rest — Settings, Memory, Voice, Cards and sensible extras. */}
      {menuOpen && (
        <>
          <button
            type="button"
            className="ph-drawer-scrim"
            aria-label="Close menu"
            onClick={() => setMenuOpen(false)}
          />
          <nav className="ph-drawer" aria-label="Menu">
            <div className="ph-drawer-head">
              <span className="ph-mono-label">J.A.R.V.I.S.</span>
              <button
                type="button"
                className="ph-icon-btn ph-glass"
                aria-label="Close menu"
                onClick={() => setMenuOpen(false)}
              >
                <Icon name="close" size={17} />
              </button>
            </div>
            <button
              type="button"
              className="ph-drawer-new"
              onClick={() => {
                setMenuOpen(false);
                onNewChat?.();
              }}
            >
              <Icon name="plus" size={17} />
              <span>New Chat</span>
            </button>
            <div className="ph-drawer-label">Recent chats</div>
            {conversations.length === 0 && <p className="ph-drawer-empty">No saved chats yet.</p>}
            {conversations.map((cv) => (
              <button
                key={cv.id}
                type="button"
                className="ph-drawer-item"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenConversation?.(cv.id);
                }}
              >
                <Icon name="chat" size={16} />
                <span className="ph-drawer-chat-title">{cv.title || cv.preview || "Chat"}</span>
              </button>
            ))}
            <div className="ph-drawer-label">JARVIS</div>
            {NAV.map((n) => (
              <button
                key={n.id}
                type="button"
                className="ph-drawer-item"
                data-gesture-safe="true"
                onClick={() => {
                  setMenuOpen(false);
                  openNav[n.id][1]();
                }}
              >
                <Icon name={n.icon} size={16} />
                <span>{n.label}</span>
              </button>
            ))}
            <button
              type="button"
              className="ph-drawer-item"
              onClick={() => {
                setMenuOpen(false);
                onOpenSettings("voice");
              }}
            >
              <Icon name="mic" size={16} />
              <span>Voice</span>
            </button>
            <button
              type="button"
              className="ph-drawer-item"
              onClick={() => {
                setMenuOpen(false);
                onOpenSettings();
              }}
            >
              <Icon name="settings" size={16} />
              <span>Settings</span>
            </button>
            <button
              type="button"
              className="ph-drawer-item"
              aria-pressed={cardsOpen}
              onClick={() => {
                setMenuOpen(false);
                setCardsOpen(!cardsOpen);
              }}
            >
              <Icon name="activity" size={16} />
              <span>Cards</span>
              <span className="ph-drawer-state">{cardsOpen ? "On" : "Off"}</span>
            </button>
            <button
              type="button"
              className="ph-drawer-item"
              onClick={() => {
                setMenuOpen(false);
                onOpenHandsFree();
              }}
            >
              <Icon name="hand" size={16} />
              <span>Activities</span>
            </button>
            <button
              type="button"
              className="ph-drawer-item"
              aria-pressed={agentMode}
              onClick={() => {
                setMenuOpen(false);
                onToggleAgents();
              }}
            >
              <Icon name="robot" size={16} />
              <span>Agents</span>
              <span className="ph-drawer-state">{agentMode ? "On" : "Off"}</span>
            </button>
            {onOpenTasks && (
              <button
                type="button"
                className="ph-drawer-item"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenTasks();
                }}
              >
                <Icon name="history" size={16} />
                <span>Tasks</span>
              </button>
            )}
            <button
              type="button"
              className="ph-drawer-item"
              onClick={() => {
                setMenuOpen(false);
                onOpenSettings("doctor");
              }}
            >
              <Icon name="wrench" size={16} />
              <span>Check &amp; fix setup</span>
            </button>
          </nav>
        </>
      )}

      <main className="home-main" ref={mainRef}>
        {IS_MOBILE ? (
          <>
            {/* The vertical photonic ribbon, down the centre behind the words. */}
            <div className="ph-stage ph-stage--vertical" aria-label="JARVIS">
              {coreButton(true)}
              <div className="ph-core-label ph-glass ph-mono-label" role="status">
                {ribbonLabel(shownStatus)}
              </div>
            </div>
            {/* Parked approvals and "which one?" questions, answerable here (nothing when none). */}
            <WaitingWidget />
            <PhoneHome
              status={shownStatus}
              messages={messages}
              weather={weather}
              schedule={schedule}
              toFix={readinessRows({
                sysInfo,
                appControlOn,
                pcConfig,
                pcState,
                tvConfig,
                onOpenSettings,
                onOpenRemote,
                onOpenAppControl: () => setGuideOpen(true),
                offline: isOffline(),
                onOpenNetwork: () => void androidPlatform.system.control("wifi"),
              }).filter((r) => r.tone === "warn")}
              onCheckSetup={() => onOpenSettings("doctor")}
              routines={listRoutines()}
              onAsk={ask}
              onSend={onSend}
              runAction={runAction}
              onOpenChat={() => setChatOpen(true)}
              agentRow={agentRow}
              activeGoal={activeTask?.goal}
              onOpenTasks={onOpenTasks}
              onStopTask={onStopTask}
              onNewChat={onNewChat}
              onOpenHistory={openHistory}
              hasHistory={conversations.length > 0}
            />
          </>
        ) : (
          <section className="ph-stage" aria-label="JARVIS">
            {coreButton(false)}
            <div className="ph-core-label ph-glass ph-mono-label" role="status">
              {ribbonLabel(shownStatus)}
            </div>
            <div className="ph-status-line" role="status">
              <strong>{title}</strong>
              {shownStatus === "working" && activeTask?.goal ? activeTask.goal : hint}
            </div>

            {lastReply && (
              <button type="button" className="hero-reply" onClick={() => setChatOpen(true)}>
                {lastAsk && <span className="hero-reply-q">{plain(lastAsk.text)}</span>}
                <span className="hero-reply-a">
                  {replyText ||
                    (lastReply.streaming
                      ? "…"
                      : replyExtras
                        ? "Done — see the result in the chat."
                        : onlyVisual(lastReply.text)
                          ? "See the answer in the chat."
                          : "…")}
                </span>
                <span className="hero-reply-more">
                  {replyExtras > 0 && `${replyExtras} result${replyExtras === 1 ? "" : "s"} · `}
                  Open conversation
                  <Icon name="arrowRight" size={13} />
                </span>
              </button>
            )}

            {agentRow}
            <AskBar
              onSend={ask}
              onWarm={onWarm}
              onListen={onListen}
              status={shownStatus}
              placeholder={agentPlaceholder || "Ask, or say ‘Hey Jarvis’..."}
            />
            {!messages.some((m) => m.role === "user") && (
              <div className="hero-starters">
                {STARTERS.map((s) => (
                  <button key={s} className="hero-starter" onClick={() => ask(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {/* Right-edge CHAT handle: 380px drawer on PC, full-height sheet on Android. */}
      {!chatOpen && (
        <button
          type="button"
          className="ph-chat-handle ph-glass"
          aria-label="Open chat"
          aria-haspopup="dialog"
          onClick={() => setChatOpen(true)}
        >
          <span>Chat ▴</span>
        </button>
      )}

      {cardsOpen && (
        <div className="ph-cards-overlay ph-glass" aria-label="Cards">
          <button
            type="button"
            className="ph-icon-btn ph-glass ph-cards-close"
            aria-label="Close cards"
            onClick={() => setCardsOpen(false)}
          >
            <Icon name="close" size={17} />
          </button>
          {column("left")}
          {column("right")}
        </div>
      )}

      {IS_MOBILE && (
        <Composer
          Core={PulseButton}
          status={shownStatus}
          busy={busy}
          wakeOn={wakeActive(sysInfo)}
          placeholder={agentPlaceholder}
          onSend={ask}
          onWarm={onWarm}
          onListen={onListen}
          onStop={onStop}
          more={{
            routines: listRoutines(),
            runRoutine: (name) => runRoutine(runAction, onSend, name),
            onPhoto: onUpload,
            searchNext,
            onSearchNext,
            onOpenIdeas: () => setCapsOpen(true),
          }}
        />
      )}

      {/* ── overlays ── */}
      <SkillsOverlay
        onOpenHandsFree={onOpenHandsFree}
        open={skillsOpen}
        onClose={() => setSkillsOpen(false)}
        recordings={recordings}
        runAction={runAction}
        allowedDirs={allowedDirs}
        onSaveDirs={onSaveDirs}
      />
      <CapabilitiesOverlay
        open={capsOpen}
        onClose={() => setCapsOpen(false)}
        onTry={tryExample}
        status={status}
        runAction={runAction}
        onSend={onSend}
      />
      <PowerOverlay
        open={powerOpen}
        onClose={() => setPowerOpen(false)}
        runAction={runAction}
        d={d}
        appControlOn={appControlOn}
        onOpenAppControl={() => setGuideOpen(true)}
      />
      {IS_MOBILE && (
        <AppControlGuide
          open={guideOpen && !appControlOn}
          onClose={() => setGuideOpen(false)}
          runAction={runAction}
        />
      )}
      <MemoryOverlay
        pcPaired={Boolean(pcConfig?.host)}
        open={memoryOpen}
        onClose={closeMemory}
        memory={memory}
        currentCount={messages.length}
        onRemember={onRemember}
        onForget={onForget}
        onEditFact={onEditFact}
        onClearCategory={onClearCategory}
        onMemoryChanged={onMemoryChanged}
        onOpenChat={() => {
          closeMemory();
          setChatOpen(true);
        }}
        onOpenConversation={(id) => {
          onOpenConversation(id);
          closeMemory();
          setChatOpen(true);
        }}
      />
      <ChatOverlay
        onOpenTasks={onOpenTasks}
        onStopTask={onStopTask}
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        status={status}
        messages={messages}
        onSend={onSend}
        onWarm={onWarm}
        onStop={onStop}
        onReset={onReset}
        onUpload={onUpload}
        runAction={runAction}
        onNotify={onNotify}
        conversations={conversations}
        onNewChat={onNewChat}
        onOpenConversation={onOpenConversation}
        onDeleteConversation={onDeleteConversation}
        onRefreshConversations={onRefreshConversations}
        onClearConversations={onClearConversations}
        prefill={prefill}
        historyAsk={historyAsk}
        providerRequired={Boolean(sysInfo?.needs_setup)}
        onSetupProvider={() => onOpenSettings("keys")}
        onListen={onListen}
        conversationMode={conversationMode}
        onConversationMode={onConversationMode}
        agentMode={agentMode}
        activeAgent={activeAgent}
        pcPaired={Boolean(pcConfig?.host)}
        wakeOn={wakeActive(sysInfo)}
        onPickAgent={onPickAgent}
        onToggleAgents={onToggleAgents}
      />
    </div>
  );
}
