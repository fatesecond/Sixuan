import { useEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import type { Crop } from './catalog'
import { center, decode, draw, frameRatio } from './pictures'
import { Modal } from './Parts'

function Adjust({
  image,
  crop,
  change,
  category,
}: {
  image: ImageBitmap
  crop: Crop
  change: (s: Crop) => void
  category: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ left: number; top: number; crop: Crop } | null>(null)
  const ratio = frameRatio(category)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (ctx) draw(ctx, image, crop)
  }, [image, crop])
  return (
    <div className="adjust">
      <canvas
        ref={canvas}
        width={650}
        height={Math.round(650 / ratio)}
        style={{ aspectRatio: String(ratio) }}
        aria-label="拖动图像调整展示位置"
        onPointerDown={(e) => {
          drag.current = { left: e.clientX, top: e.clientY, crop }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!drag.current) return
          const { left, top, crop: start } = drag.current
          const rect = e.currentTarget.getBoundingClientRect()
          const scale = Math.max(rect.width / image.width, rect.height / image.height) * start.zoom
          const clamp = (v: number) => Math.max(0, Math.min(1, v))
          const dx = image.width * scale - rect.width,
            dy = image.height * scale - rect.height
          change({
            ...start,
            x: dx > 1 ? clamp(start.x - (e.clientX - left) / dx) : start.x,
            y: dy > 1 ? clamp(start.y - (e.clientY - top) / dy) : start.y,
          })
        }}
        onLostPointerCapture={() => (drag.current = null)}
        onPointerUp={() => (drag.current = null)}
      />
      <div className="adjust-controls">
        {(['zoom', 'x', 'y'] as const).map((k, i) => (
          <label key={k}>
            <span>{['缩放', '水平', '垂直'][i]}</span>
            <input
              type="range"
              min={k === 'zoom' ? 1 : 0}
              max={k === 'zoom' ? 3 : 1}
              step=".01"
              value={crop[k]}
              onChange={(e) => change({ ...crop, [k]: Number(e.target.value) })}
            />
            <span>{Math.round(crop[k] * 100)}%</span>
          </label>
        ))}
      </div>
    </div>
  )
}

export function CropDialog({
  blob,
  value,
  category,
  close,
  apply,
  editing,
}: {
  blob: Blob
  value: Crop
  category: string
  close: () => void
  apply: (crop: Crop) => void
  editing: boolean
}) {
  const [image, setImage] = useState<ImageBitmap>()
  const [url, setUrl] = useState('')
  const [crop, change] = useState(value)
  const [adjusting, setMode] = useState(editing)
  const [failed, fail] = useState(false)
  useEffect(() => {
    let stop = false
    let decoded: ImageBitmap | undefined
    const src = URL.createObjectURL(blob)
    setUrl(src)
    decode(blob)
      .then((v) => {
        if (stop) v.close()
        else {
          decoded = v
          setImage(v)
        }
      })
      .catch(() => fail(true))
    return () => {
      stop = true
      URL.revokeObjectURL(src)
      decoded?.close()
    }
  }, [blob])
  return (
    <Modal label={adjusting ? '调整封面' : '高清预览'} kind="photo-dialog" close={close}>
      <h2>
        {adjusting ? '调整封面' : '高清预览'}{' '}
        {image && (
          <small>
            {image.width} × {image.height}
          </small>
        )}
      </h2>
      {failed ? (
        <p>无法读取图片</p>
      ) : (
        image && (
          <>
            {adjusting ? (
              <Adjust category={category} image={image} crop={crop} change={change} />
            ) : (
              <img className="original-size" src={url} alt="封面原图" />
            )}
            <div className="photo-actions">
              {adjusting ? (
                <button className="am-link" type="button" onClick={() => change(center)}>
                  <RotateCcw size={14} />
                  居中重置
                </button>
              ) : (
                <span />
              )}
              <button type="button" className="am-btn" onClick={() => setMode(!adjusting)}>
                {adjusting ? '查看原图' : '调整位置'}
              </button>
              <button type="button" className="am-btn am-solid" onClick={() => apply(crop)}>
                使用此封面
              </button>
            </div>
          </>
        )
      )}
    </Modal>
  )
}
