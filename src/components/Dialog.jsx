import { useEffect, useRef, useState } from 'preact/hooks';

/** Modal built on <dialog>, which handles focus trapping and Esc. */
export function Dialog({ title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      class="dialog"
      aria-label={title}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onMouseDown={(event) => { if (event.target === ref.current) onClose(); }}
    >
      <div class="dialog-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

/** Runs the action, closes on success, and shows the error in place otherwise. */
export function ActionForm({ submitLabel, danger = false, disabled = false, onSubmit, onClose, children }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit();
      onClose();
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit}>
      {children}
      {error && <p class="form-error" role="alert">{error}</p>}
      <div class="dialog-actions">
        <button type="button" class="btn" onClick={onClose} disabled={busy}>取消</button>
        <button type="submit" class={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy || disabled}>
          {busy ? '请稍候…' : submitLabel}
        </button>
      </div>
    </form>
  );
}

export function ConfirmDialog({ title, message, submitLabel, danger, onSubmit, onClose }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <ActionForm submitLabel={submitLabel} danger={danger} onSubmit={onSubmit} onClose={onClose}>
        <p>{message}</p>
      </ActionForm>
    </Dialog>
  );
}

export function NameDialog({ title, initial = '', submitLabel, onSubmit, onClose }) {
  const [value, setValue] = useState(initial);
  const input = useRef(null);
  useEffect(() => { input.current.select(); }, []);
  const name = value.trim();
  return (
    <Dialog title={title} onClose={onClose}>
      <ActionForm submitLabel={submitLabel} disabled={!name || name === initial} onSubmit={() => onSubmit(name)} onClose={onClose}>
        <input ref={input} class="field" value={value} maxLength={150} aria-label="名称" onInput={(event) => setValue(event.target.value)} autofocus />
      </ActionForm>
    </Dialog>
  );
}

export function MoveDialog({ count, folders, current, onSubmit, onClose }) {
  const [target, setTarget] = useState(current ?? '');
  return (
    <Dialog title={`移动 ${count} 个文件到`} onClose={onClose}>
      <ActionForm submitLabel="移动" onSubmit={() => onSubmit(target)} onClose={onClose}>
        <div class="choice-list" role="radiogroup" aria-label="目标文件夹">
          {['', ...folders].map((folder) => (
            <label key={folder} class="choice">
              <input type="radio" name="folder" checked={target === folder} onChange={() => setTarget(folder)} />
              <span>{folder || '未归类'}</span>
            </label>
          ))}
        </div>
      </ActionForm>
    </Dialog>
  );
}

const DUPLICATE_CHOICES = [
  ['skip', '跳过', '不上传同名文件，其余照常上传'],
  ['replace', '替换', '转换成功后覆盖旧内容，名称和文件夹不变'],
  ['keep', '都保留', '作为新文件另存一份'],
];

export function DuplicateDialog({ names, onSubmit, onClose }) {
  const [choice, setChoice] = useState('skip');
  return (
    <Dialog title={`${names.length} 个文件以前传过`} onClose={onClose}>
      <ActionForm submitLabel="继续" onSubmit={() => onSubmit(choice)} onClose={onClose}>
        <ul class="name-list">{names.map((name) => <li key={name}>{name}</li>)}</ul>
        <div class="choice-list" role="radiogroup" aria-label="同名文件怎么处理">
          {DUPLICATE_CHOICES.map(([value, label, hint]) => (
            <label key={value} class="choice">
              <input type="radio" name="duplicate" checked={choice === value} onChange={() => setChoice(value)} />
              <span>{label}<small>{hint}</small></span>
            </label>
          ))}
        </div>
      </ActionForm>
    </Dialog>
  );
}
