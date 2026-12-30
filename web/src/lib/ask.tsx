import { useState, type FormEvent, type KeyboardEvent } from 'react';

const onEscape = (act: () => void) => (e: KeyboardEvent) => void (e.key === 'Escape' && act());

/** Asks for a name, in the place where it is used. `check` says what is wrong with one. */
export function NameForm({ label, value = '', button = 'Save', most = 80, check, onDone, onCancel }: { label: string; value?: string; button?: string; most?: number; check?: (name: string) => string | undefined; onDone: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(value);
  const [problem, setProblem] = useState<string>();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const wrong = check?.(name.trim());
    wrong ? setProblem(wrong) : onDone(name.trim());
  };
  return (
    <form className="ask" onSubmit={submit} onKeyDown={onEscape(onCancel)}>
      <input autoFocus required maxLength={most} aria-label={label} placeholder={label} value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
      <button className="button">{button}</button>
      <button type="button" className="quiet" onClick={onCancel}>
        Cancel
      </button>
      {problem && (
        <p className="message bad" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

/** Asks before something is gone for good. */
export function Sure({ question, button = 'Delete', onYes, onNo }: { question: string; button?: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="ask" role="alertdialog" aria-label={question} onKeyDown={onEscape(onNo)}>
      <p>{question}</p>
      <button type="button" className="button danger" onClick={onYes}>
        {button}
      </button>
      <button type="button" className="quiet" autoFocus onClick={onNo}>
        Keep
      </button>
    </div>
  );
}
