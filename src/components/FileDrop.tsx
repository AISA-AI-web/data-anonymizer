import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { UploadIcon } from './Icons';

interface Props {
  accept: string;
  title: string;
  hint: string;
  onFile: (file: File) => void;
  /** With this, several files can be chosen or dropped at once (one file still goes to onFile). */
  onFiles?: (files: File[]) => void;
}

export function FileDrop({ accept, title, hint, onFile, onFiles }: Props) {
  const take = (list: FileList | null | undefined) => {
    const files = [...(list ?? [])];
    if (onFiles && files.length > 1) onFiles(files);
    else if (files[0]) onFile(files[0]);
  };
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    take(e.dataTransfer.files);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.current?.click();
    }
  };

  return (
    <div
      className={`dropzone${dragging ? ' dragging' : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => input.current?.click()}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <UploadIcon />
      <p style={{ margin: '0.5rem 0 0.25rem' }}>
        <strong>{title}</strong>
      </p>
      <p className="muted small" style={{ margin: 0 }}>
        {hint}
      </p>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={!!onFiles}
        className="visually-hidden"
        tabIndex={-1}
        onChange={(e) => {
          take(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}
