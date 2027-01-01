import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import type { Todo } from '../api';
import type { AgentNode, Item } from '../transcript';
import { groupTurns, type Turn } from '../group';
import { PlanCard } from './PlanCard';
import { QuestionCard } from './QuestionCard';
import { AnswerBlock, RewoundRow, SkillLoadedRow, CommandsRow, CompactedDivider, ExploreRow, NoticeRow, TasksCard, ThinkingRow, TurnFooter, UserBlock } from './blocks';
import { MessageEdit } from './MessageEdit';
import { AgentsProvider, ToolOrAgent } from './Agents';
import { MotionRoot, Rise } from './Motion';

/** The latest task list written during a turn, if any. */
function turnTodos(turn: Turn): Todo[] | null {
  let todos: Todo[] | null = null;
  for (const b of turn.blocks) {
    if (b.kind === 'item' && b.item.kind === 'tool' && b.item.display?.kind === 'todos') todos = b.item.display.todos;
  }
  return todos && todos.length ? todos : null;
}

/** The message being edited (screen 21): its position among the user messages, and its text. */
export interface Editing { index: number; text: string }

export function Conversation({ items, running, empty, sessionId = null, pendingIds = [], agents = {}, agentOrder = [],
  editing = null, editBusy = false, onEditStart, onEditCancel, onEditSend, onQuote, onReport }: {
  items: Item[]; running: boolean; empty: React.ReactNode; sessionId?: string | null; pendingIds?: string[];
  /** Cavalry and Infantry: drawn as cards in place of the tool call that sent them. */
  agents?: Record<string, AgentNode>; agentOrder?: string[];
  /** A user message being edited (screen 21): the card takes its place, the stream below dims. */
  editing?: Editing | null; editBusy?: boolean;
  onEditStart?: (index: number, text: string) => void;
  onEditCancel?: () => void;
  onEditSend?: (text: string) => void;
  /** Quote selected prose from an answer into the composer (screen 25). */
  onQuote?: (text: string) => void;
  /** Report a reply. Offered on the last answer of each finished turn. */
  onReport?: (text: string) => void;
}) {
  const turns = groupTurns(items);
  // Very long chats: render only the newest turns, and reveal earlier ones on demand, so the DOM
  // stays small enough that the tab never crashes and reloads back to Home.
  const PAGE = 80;
  const [limit, setLimit] = useState(PAGE);
  const shownTurns = turns.length > limit ? turns.slice(turns.length - limit) : turns;
  // The tool a permission card is waiting on: the last one still running.
  const waitingOn = pendingIds.some((id) => id.startsWith('perm_'))
    ? [...items].reverse().find((it) => it.kind === 'tool' && it.endAt === null)?.key : undefined;
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // "Load earlier turns" keeps the reader's place: the scroll offset grows by the height added above.
  const keepPlace = useRef(false);
  const prevHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (keepPlace.current && prevHeight.current !== null) el.scrollTop += el.scrollHeight - prevHeight.current;
    keepPlace.current = false;
    prevHeight.current = el.scrollHeight;
  });
  // Jump to latest (screen 23): how many new items arrived while the reader was scrolled up.
  const [behind, setBehind] = useState(0);
  const seen = useRef(items.length);

  // Follow new output only while the reader is at the bottom.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (stick.current) { el.scrollTop = el.scrollHeight; setBehind(0); }
    else if (items.length > seen.current) setBehind((b) => b + items.length - seen.current);
    seen.current = items.length;
  }, [items, agents]);

  const jumpToLatest = () => {
    stick.current = true;
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setBehind(0);
  };

  // The user message being edited, and the turn it sits in: everything after it dims.
  // Indices count every user message, so windowing the turns keeps them correct.
  let userCount = -1;
  const turnUserIndex = turns.map((t) => (t.user ? ++userCount : -1));
  const shownUserIndex = turnUserIndex.slice(turnUserIndex.length - shownTurns.length);
  const editTurn = editing ? shownUserIndex.indexOf(editing.index) : -1;

  return (
    <MotionRoot><AgentsProvider value={{ agents, order: agentOrder, sessionId }}>
    <div className="relative flex min-h-0 flex-1 flex-col">
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto"
      onScroll={(e) => {
        const el = e.currentTarget;
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        if (atBottom && !stick.current) setBehind(0);
        stick.current = atBottom;
      }}>
      <div className="mx-auto flex max-w-[880px] flex-col gap-6 px-8 pt-8 pb-6" aria-live="polite" aria-busy={running}>
        {!items.length && empty}
        {turns.length > limit && (
          <button type="button" onClick={() => { keepPlace.current = true; setLimit((l) => l + PAGE); }}
            className="self-center rounded-full border border-border bg-surface px-4 py-1.5 text-[13px] font-medium text-muted hover:border-gold hover:text-text">
            Load earlier turns ({turns.length - limit} more)
          </button>
        )}
        {shownTurns.map((turn, i) => {
          const todos = turnTodos(turn);
          const live = running && i === shownTurns.length - 1;
          const ui = shownUserIndex[i];
          const isEditing = editing !== null && ui === editing.index && turn.user;
          const dimmed = editTurn !== -1 && i > editTurn;
          const lastAnswer = live ? undefined : turn.blocks.findLast((b) => b.kind === 'item' && b.item.kind === 'assistant')?.key;
          return (
            <article key={turn.key} className={dimmed ? 'pointer-events-none opacity-40 select-none' : undefined}><Rise still={!live} className="flex flex-col gap-3">
              {todos && live && <TasksCard todos={todos} live />}
              {turn.user && !isEditing && (
                <UserBlock item={turn.user} onEdit={onEditStart && !editing ? () => onEditStart(ui, turn.user!.text) : undefined} />
              )}
              {isEditing && turn.user && (
                <MessageEdit text={editing.text} busy={editBusy} onCancel={() => onEditCancel?.()} onSend={(t) => onEditSend?.(t)} />
              )}
              {turn.user?.expanded === 'skill' && !isEditing && <SkillLoadedRow name={turn.user.text.match(/^\/([\w.:-]+)/)?.[1] ?? ''} />}
              {turn.blocks.map((b) => {
                if (b.kind === 'explore') return <ExploreRow key={b.key} tools={b.tools} />;
                if (b.kind === 'commands') return <CommandsRow key={b.key} tools={b.tools} awaitingKey={waitingOn} />;
                const it = b.item;
                switch (it.kind) {
                  case 'thinking': return <ThinkingRow key={b.key} item={it} />;
                  case 'tool': return <ToolOrAgent key={b.key} tool={it} awaiting={it.key === waitingOn} />;
                  case 'assistant': return <AnswerBlock key={b.key} item={it} onQuote={onQuote} onReport={b.key === lastAnswer ? onReport : undefined} />;
                  case 'notice': return <NoticeRow key={b.key} item={it} />;
                  case 'compacted': return <CompactedDivider key={b.key} item={it} />;
                  case 'rewound': return <RewoundRow key={b.key} item={it} />;
                  case 'plan': return <PlanCard key={b.key} item={it} sessionId={sessionId} waiting={pendingIds.includes(it.id)} />;
                  case 'question': return <QuestionCard key={b.key} item={it} sessionId={sessionId} waiting={pendingIds.includes(it.id)} />;
                  case 'footer': return <div key={b.key}>{todos && <div className="mb-3"><TasksCard todos={todos} live={false} /></div>}<TurnFooter item={it} /></div>;
                  default: return null;
                }
              })}
            </Rise></article>
          );
        })}
      </div>
    </div>
    {/* Jump to latest (23): a gold-tint chip with the count, and the button that scrolls down. */}
    {behind > 0 && (
      <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-6">
        <div className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-border bg-surface p-1 shadow-composer">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-gold-tint px-2.5 py-1 text-[12px] font-medium text-gold-text">
            <span className="h-1.5 w-1.5 rounded-full bg-gold" />
            {behind} new message{behind === 1 ? '' : 's'}
          </span>
          <button type="button" onClick={jumpToLatest}
            className="inline-flex items-center gap-1.5 rounded-full py-1 pr-3 pl-1.5 text-[13px] font-semibold hover:bg-sidebar">
            <ArrowDown size={15} />Jump to latest
          </button>
        </div>
      </div>
    )}
    </div>
    </AgentsProvider></MotionRoot>
  );
}
