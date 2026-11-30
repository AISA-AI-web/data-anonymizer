import { useState } from 'react';
import { copyText, downloadFile } from '../lib/download';
import { isEncryptedKeyFile, parseKeyFile } from '../lib/keyfile';
import { REIDENTIFY_REMINDERS, USER_GUIDE_URL } from '../lib/policy';
import {
  REIDENTIFY_ACCEPT,
  reidentifyFile,
  reidentifyText,
  type ReidentifiedFile,
  type ReidentifyStats,
} from '../lib/reidentify';
import type { KeyData } from '../lib/types';
import { reidentifyBatch, zipBatch, type BatchItem } from '../lib/batch';
import { DataPreview } from './DataPreview';
import { FileDrop } from './FileDrop';
import { CopyIcon, DownloadIcon, KeyIcon } from './Icons';
import { Notice } from './Notice';

interface Props {
  sessionKey: KeyData | null;
  onKeyLoaded: (key: KeyData) => void;
  openTutorial: () => void;
}

type Result =
  | { kind: 'file'; file: ReidentifiedFile; stats: ReidentifyStats }
  | { kind: 'text'; text: string; stats: ReidentifyStats }
  | { kind: 'batch'; items: BatchItem[]; stats: ReidentifyStats };

export function ReidentifyFlow({ sessionKey, onKeyLoaded, openTutorial }: Props) {
  const [key, setKey] = useState<KeyData | null>(sessionKey);
  const [lockedKey, setLockedKey] = useState<{ name: string; text: string } | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [mode, setMode] = useState<'file' | 'paste'>('file');
  const [pasted, setPasted] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);

  async function loadKeyFile(file: File) {
    setKeyError(null);
    setResult(null);
    const text = await file.text();
    if (isEncryptedKeyFile(text)) {
      setLockedKey({ name: file.name, text });
      return;
    }
    try {
      const k = await parseKeyFile(text);
      setKey(k);
      onKeyLoaded(k);
    } catch (e) {
      setKeyError(e instanceof Error ? e.message : 'That key file could not be read.');
    }
  }

  async function unlock() {
    if (!lockedKey) return;
    setBusy(true);
    setKeyError(null);
    try {
      const k = await parseKeyFile(lockedKey.text, passphrase);
      setKey(k);
      onKeyLoaded(k);
      setLockedKey(null);
      setPassphrase('');
    } catch (e) {
      setKeyError(e instanceof Error ? e.message : 'The key could not be unlocked.');
    } finally {
      setBusy(false);
    }
  }

  async function processFile(file: File) {
    if (!key) return;
    setError(null);
    setBusy(true);
    try {
      const out = await reidentifyFile(file.name, await file.arrayBuffer(), key);
      setResult({ kind: 'file', file: out, stats: out.stats });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That file could not be read.');
    } finally {
      setBusy(false);
    }
  }

  async function processFiles(files: File[]) {
    if (!key) return;
    setError(null);
    setResult(null);
    setBusy(true);
    setProgress(`0 of ${files.length}`);
    try {
      const out = await reidentifyBatch(
        files.map((f) => ({ name: f.name, buffer: () => f.arrayBuffer() })),
        key,
        (done, total) => setProgress(`${done} of ${total}`),
      );
      setResult({ kind: 'batch', items: out.items, stats: out.stats });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  async function downloadAll(items: BatchItem[]) {
    setBusy(true);
    try {
      downloadFile(await zipBatch(items), 'reidentified-files.zip', 'application/zip');
    } finally {
      setBusy(false);
    }
  }

  function processText() {
    if (!key) return;
    const out = reidentifyText(pasted, key);
    setResult({ kind: 'text', text: out.text, stats: out.stats });
  }

  const tokenCount = key ? Object.keys(key.tokens).length : 0;

  return (
    <section aria-labelledby="reid-heading">
      <div className="eyebrow">Step 2 of the round trip</div>
      <h2 id="reid-heading">Re-identify the AI’s results</h2>
      <p className="lead">
        Put the real names and IDs back into what the AI gave you. This works with spreadsheets (CSV, Excel), Word
        documents (.docx), text and Markdown files, or text you paste in. Everything happens in this browser: the
        AI never sees the names.
      </p>
      <p className="small muted help-line">
        First time?{' '}
        <button className="link-btn" onClick={openTutorial}>
          Watch the tutorial
        </button>{' '}
        or see “How to put the names back” in the{' '}
        <a href={USER_GUIDE_URL} target="_blank" rel="noopener">
          user guide
        </a>
        .
      </p>

      <div className="stack">
        <div className="card stack">
          <h3>
            <KeyIcon /> 1. Key
          </h3>
          {key ? (
            <div className="row">
              <span className="badge badge--low">Key loaded</span>
              <span className="small">
                {tokenCount.toLocaleString()} codes from <strong>{key.sourceFile}</strong>
                {key.batch && <> · batch {key.batch}</>} · created {new Date(key.createdAt).toLocaleString()}
              </span>
              <span className="spacer" />
              <button
                className="link-btn small"
                onClick={() => {
                  setKey(null);
                  setResult(null);
                }}
              >
                Use a different key file
              </button>
            </div>
          ) : lockedKey ? (
            <form
              className="row"
              style={{ alignItems: 'flex-end' }}
              onSubmit={(e) => {
                e.preventDefault();
                void unlock();
              }}
            >
              <label className="field">
                Passphrase for {lockedKey.name}
                <input
                  type="password"
                  value={passphrase}
                  autoFocus
                  autoComplete="current-password"
                  onChange={(e) => setPassphrase(e.target.value)}
                />
              </label>
              <button className="btn" type="submit" disabled={!passphrase || busy}>
                {busy ? 'Unlocking…' : 'Unlock key'}
              </button>
              <button type="button" className="link-btn small" onClick={() => setLockedKey(null)}>
                Cancel
              </button>
            </form>
          ) : (
            <FileDrop
              accept=".json"
              title="Drop your key file here, or click to choose it"
              hint="The PRIVATE-reidentification-key file you saved when you anonymized the data."
              onFile={loadKeyFile}
            />
          )}
          {keyError && (
            <Notice tone="danger">
              <p>{keyError}</p>
            </Notice>
          )}
        </div>

        <div className="card stack" aria-disabled={!key} style={key ? undefined : { opacity: 0.55 }}>
          <h3>2. The AI’s results</h3>
          <div className="tabs" role="tablist" style={{ gap: '0.5rem' }}>
            <button
              className={`btn btn--small ${mode === 'file' ? '' : 'btn--secondary'}`}
              role="tab"
              aria-selected={mode === 'file'}
              onClick={() => setMode('file')}
            >
              Upload a file
            </button>
            <button
              className={`btn btn--small ${mode === 'paste' ? '' : 'btn--secondary'}`}
              role="tab"
              aria-selected={mode === 'paste'}
              onClick={() => setMode('paste')}
            >
              Paste text
            </button>
          </div>
          {!key ? (
            <p className="small muted">Load the key first.</p>
          ) : mode === 'file' ? (
            <FileDrop
              accept={REIDENTIFY_ACCEPT}
              title={busy ? `Working…${progress ? ` ${progress}` : ''}` : 'Drop the AI’s output files here'}
              hint="One file or many at once (all with this key). Word (.docx), CSV, TSV, Excel (.xlsx), .txt, .md, .json or .html. A Google Doc: File → Download → Microsoft Word first."
              onFile={processFile}
              onFiles={processFiles}
            />
          ) : (
            <div className="stack">
              <label className="field">
                <span className="visually-hidden">AI response</span>
                <textarea
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  placeholder="Paste the AI’s answer here, e.g. “STU-004 and STU-017 need support with fractions…”"
                />
              </label>
              <div>
                <button className="btn" onClick={processText} disabled={!pasted.trim()}>
                  Put the names back
                </button>
              </div>
            </div>
          )}
          {error && (
            <Notice tone="danger" title="That file could not be used">
              <p>{error}</p>
            </Notice>
          )}
        </div>

        {result && (
          <div className="card stack">
            <h3>3. Result</h3>
            <ResultSummary stats={result.stats} />
            {result.kind === 'batch' ? (
              <BatchList items={result.items} busy={busy} onDownloadAll={() => void downloadAll(result.items)} />
            ) : result.kind === 'file' ? (
              <>
                {result.file.previewTable ? (
                  <DataPreview table={result.file.previewTable} maxRows={10} />
                ) : (
                  <pre className="snippet">{result.file.previewText?.slice(0, 5000)}</pre>
                )}
                <div>
                  <button
                    className="btn"
                    onClick={() => downloadFile(result.file.data, result.file.fileName, result.file.mimeType)}
                  >
                    <DownloadIcon /> Download {result.file.fileName}
                  </button>
                </div>
              </>
            ) : (
              <>
                <pre className="snippet">{result.text}</pre>
                <div className="row">
                  <button
                    className="btn"
                    onClick={async () => {
                      setCopied(await copyText(result.text));
                      setTimeout(() => setCopied(false), 2000);
                    }}
                  >
                    <CopyIcon /> {copied ? 'Copied' : 'Copy text'}
                  </button>
                  <button
                    className="btn btn--secondary"
                    onClick={() => downloadFile(result.text, 'ai-results-reidentified.txt', 'text/plain;charset=utf-8')}
                  >
                    <DownloadIcon /> Download as .txt
                  </button>
                </div>
              </>
            )}
            <Notice tone="gold" title="Before you act on these results">
              <ul>
                {REIDENTIFY_REMINDERS.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </Notice>
          </div>
        )}
      </div>
    </section>
  );
}

function ResultSummary({ stats }: { stats: ReidentifyStats }) {
  const unknown = [...stats.unknown];
  return (
    <div className="stack">
      {stats.replaced > 0 ? (
        <Notice tone="success" title={`${stats.replaced.toLocaleString()} codes replaced`}>
          <p>{stats.restored.size.toLocaleString()} different students/values were restored.</p>
        </Notice>
      ) : (
        <Notice tone="warning" title="No codes were found">
          <p>
            Check that you loaded the key that matches this data (the batch code on both file names should be the same)
            and that the AI kept the codes in its answer.
          </p>
        </Notice>
      )}
      {unknown.length > 0 && (
        <Notice tone="warning" title="Some codes are not in the key">
          <p>
            {unknown.slice(0, 12).join(', ')}
            {unknown.length > 12 && ` and ${unknown.length - 12} more`}. The AI may have changed or invented them, or they
            come from a different batch. Treat any results attached to them with caution.
          </p>
        </Notice>
      )}
    </div>
  );
}

function BatchList({ items, busy, onDownloadAll }: { items: BatchItem[]; busy: boolean; onDownloadAll: () => void }) {
  const done = items.filter((i) => i.result);
  const failed = items.length - done.length;
  return (
    <div className="stack">
      {failed > 0 && (
        <Notice tone="danger" title={`${failed} of ${items.length} files could not be used`}>
          <p>They are marked below and left out of the download. The other files are fine.</p>
        </Notice>
      )}
      <div className="table-wrap">
        <table className="preview">
          <thead>
            <tr>
              <th>File</th>
              <th>Codes replaced</th>
              <th>Codes not in the key</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, i) => (
              <tr key={i}>
                <td>{item.source}</td>
                {item.result ? (
                  <>
                    <td>{item.result.stats.replaced.toLocaleString()}</td>
                    <td>{item.result.stats.unknown.size ? [...item.result.stats.unknown].join(', ') : '–'}</td>
                    <td>
                      <button
                        className="link-btn small"
                        onClick={() => downloadFile(item.result!.data, item.result!.fileName, item.result!.mimeType)}
                      >
                        Download
                      </button>
                    </td>
                  </>
                ) : (
                  <td colSpan={3}>{item.error}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {done.length > 0 && (
        <div>
          <button className="btn" disabled={busy} onClick={onDownloadAll}>
            <DownloadIcon /> {busy ? 'Preparing…' : `Download all ${done.length} files (.zip)`}
          </button>
        </div>
      )}
    </div>
  );
}
