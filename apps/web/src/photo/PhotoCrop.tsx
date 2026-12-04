// The crop box over the working copy. Coordinates are working-copy pixels and
// the box is drawn in percentages, so the same box shows correctly on a 375 px
// phone and a 1440 px laptop.

import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import type { CropBox } from '../../../../shared/api.ts';
import { PHOTO_OUT } from '../../../../shared/form.ts';
import { kb } from './fit.ts';
import { PHOTO_MAX_BYTES, zoomBox } from './image.ts';
import type { PhotoDraft } from './usePhotoDraft.ts';
import { Icon } from '../ui/Icon.tsx';

const pct = (v: number, of: number) => `${(v / of) * 100}%`;

export function PhotoCrop({ photo, finalUrl, busy, onBox, onUse, onClose }: {
  photo: PhotoDraft;
  finalUrl: string | null;
  busy: boolean;
  onBox: (b: CropBox) => void;
  onUse: () => void;
  onClose: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; sx: number; sy: number; box: CropBox; perPx: number } | null>(null);
  const { box, width, height, readout } = photo;

  function down(e: PointerEvent<HTMLDivElement>) {
    const rect = stage.current?.getBoundingClientRect();
    if (!rect) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, box, perPx: width / rect.width };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    onBox({ ...d.box, x: d.box.x + (e.clientX - d.sx) * d.perPx, y: d.box.y + (e.clientY - d.sy) * d.perPx });
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === e.pointerId) drag.current = null;
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 50 : 10;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    onBox({ ...box, x: box.x + m[0], y: box.y + m[1] });
  }

  const over = readout ? readout.finalBytes > PHOTO_MAX_BYTES : false;
  return (
    <div className="crop" data-testid="crop-editor">
      <div
        ref={stage}
        className="crop__stage"
        style={{ aspectRatio: `${width} / ${height}` }}
        data-testid="crop-stage"
        data-box={`${box.x},${box.y},${box.w},${box.h},${box.zoom}`}
      >
        <img src={photo.url} alt="Your photo, to crop" draggable={false} />
        <div
          className="crop__box"
          role="group"
          tabIndex={0}
          aria-label={`Crop box at ${box.x}, ${box.y}, ${box.w} by ${box.h} pixels. Drag it, or use the arrow keys.`}
          style={{ left: pct(box.x, width), top: pct(box.y, height), width: pct(box.w, width), height: pct(box.h, height) }}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={key}
        />
      </div>

      <div className="crop__side">
        <label className="field">
          <span className="field__label">Zoom ({box.zoom.toFixed(2)}×)</span>
          <input
            type="range"
            min={1}
            max={4}
            step={0.05}
            value={box.zoom}
            onChange={(e) => onBox(zoomBox(box, width, height, Number(e.target.value)))}
            data-testid="crop-zoom"
          />
        </label>
        <p className="crop__readout" data-testid="crop-readout" aria-live="polite">
          {readout ? (
            <>
              <strong>
                {kb(readout.firstBytes)} → {kb(readout.finalBytes)}
              </strong>{' '}
              <span className="nowrap">· target {kb(PHOTO_MAX_BYTES)}</span>
              <span className="field__hint">
                JPEG quality {readout.quality.toFixed(2)}
                {readout.scale < 1 ? `, shrunk to ${Math.round(readout.scale * 100)}%` : ''} · {PHOTO_OUT.width}×{PHOTO_OUT.height} px
              </span>
            </>
          ) : (
            'Measuring…'
          )}
        </p>
        {finalUrl && (
          <figure className="crop__result">
            <img src={finalUrl} alt="The photo that will be sent" width={120} height={150} />
            <figcaption className="muted">What will be sent</figcaption>
          </figure>
        )}
        <p className="field__hint">
          Working copy {width}×{height} px, {kb(photo.working.size)}. The crop is saved on this device as you move it, and on
          the server a moment later, so another device opens the same crop.
        </p>
        <div className="doc__actions">
          <button type="button" className="btn btn--primary" disabled={busy || !readout || over} onClick={onUse}>
            <Icon name="check" size="sm" />
            Use this photo
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
