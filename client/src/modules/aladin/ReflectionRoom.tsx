import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { feelings, introduction, openingPrompts, stages } from './reflection-copy.js';
import './session-tools.css';

export const reflectionPath = '/reflect';

export function ReflectionRoute() {
  const [stage, setStage] = useState(-1);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const privacy = useId();
  const current = stages[stage];

  useEffect(() => {
    if (!moved.current) return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest('.st-reflection')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [stage]);

  useEffect(() => {
    const reset = () => {
      moved.current = false;
      setAnswers({});
      setStage(-1);
    };
    const discardOnExit = () => flushSync(reset);
    const resetRestoredPage = (event: PageTransitionEvent) => {
      if (event.persisted) reset();
    };
    window.addEventListener('pagehide', discardOnExit);
    window.addEventListener('pageshow', resetRestoredPage);
    return () => {
      window.removeEventListener('pagehide', discardOnExit);
      window.removeEventListener('pageshow', resetRestoredPage);
    };
  }, []);

  function go(next: number) {
    moved.current = true;
    if (next < 0 || next === stages.length) setAnswers({});
    setStage(next);
  }

  function write(label: string) {
    return <label className="st-field" key={label}>{label}
      <textarea rows={3} autoComplete="off" aria-describedby={privacy} value={answers[label] ?? ''}
        onChange={event => setAnswers(previous => ({ ...previous, [label]: event.target.value }))}/>
    </label>;
  }

  return <div className="st-ui st-reflection">
    <div className="st-reflection-inner">
      {current && <div className="st-progress">
        <div className="st-reflection-actions">
          <span>Step {stage + 1} of {stages.length}</span>
          <button type="button" onClick={() => go(-1)}>Exit reflection</button>
        </div>
        <progress aria-label="Reflection progress" value={stage + 1} max={stages.length}/>
      </div>}
      <section key={stage} className="st-reflection-card" data-guided={Boolean(current)}>
        <h1 ref={heading} tabIndex={-1}>{current?.title ?? (stage < 0 ? 'The Ruhmaya Reflection Room' : 'Reflection complete')}</h1>
        {stage < 0 && <>
          {introduction.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
          <button type="button" className="st-primary" onClick={() => go(0)}>I AM READY TO REFLECT</button>
        </>}
        {current?.guidance.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
        {stage === 1 && <fieldset className="st-choices">
          <legend>Choose what feels closest to you today</legend>
          {feelings.map(feeling => <label key={feeling}>
            <input type="radio" name={privacy + '-feeling'} checked={answers.feeling === feeling}
              onChange={() => setAnswers(previous => ({ ...previous, feeling }))}/>{feeling}
          </label>)}
          {answers.feeling && <button type="button" onClick={() => setAnswers(({ feeling: _feeling, ...previous }) => previous)}>Clear choice</button>}
        </fieldset>}
        {(stage === 0 || stage === 5 || stage === 6) && <fieldset className="st-stack">
          {stage === 0 && <legend>Your reflection</legend>}
          <p id={privacy} className="st-muted">Writing is optional. Entries clear when you refresh, leave or close the room.</p>
          {stage === 0 && openingPrompts.map(write)}
          {stage === 5 && write('What do you need to hear?')}
          {stage === 6 && write('What is one small step you could take?')}
        </fieldset>}
        {current && <div className="st-actions">
          {stage > 0 && <button type="button" onClick={() => go(stage - 1)}>Back</button>}
          <button type="button" className="st-primary" onClick={() => go(stage + 1)}>
            {stage === 4 ? 'Continue when ready' : stage === 7 ? 'Finish reflection' : 'Continue'}
          </button>
        </div>}
        {stage === stages.length && <>
          <p>Thank you for making time for yourself.</p>
          <button type="button" className="st-primary" onClick={() => go(-1)}>Return to the beginning</button>
        </>}
      </section>
    </div>
  </div>;
}
