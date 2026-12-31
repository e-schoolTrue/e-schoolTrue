<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="560px"
    :close-on-click-modal="false"
    append-to-body
    @update:model-value="onVisibleChange"
  >
    <div class="photo-editor">
      <div class="photo-editor__stage-wrap">
        <canvas
          ref="canvasRef"
          class="photo-editor__canvas"
          :width="display.width"
          :height="display.height"
          :style="{ width: display.width + 'px', height: display.height + 'px' }"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointerleave="onPointerUp"
          @wheel.prevent="onWheel"
        />
      </div>

      <div class="photo-editor__toolbar">
        <el-button size="small" @click="rotate(-90)">Rotation ←</el-button>
        <el-button size="small" @click="rotate(90)">Rotation →</el-button>
        <el-button size="small" @click="reset">Rétablir</el-button>
      </div>

      <div class="photo-editor__zoom">
        <span>Zoom</span>
        <el-slider
          :model-value="transform.zoom"
          :min="1"
          :max="3"
          :step="0.01"
          @update:model-value="onZoomChange"
        />
        <span class="photo-editor__zoom-value">{{ Math.round(transform.zoom * 100) }}%</span>
      </div>

      <el-checkbox v-if="aspect === 'square'" v-model="whiteBackground">
        Fond blanc (logo)
      </el-checkbox>

      <p class="photo-editor__hint">Faites glisser l'image pour la recadrer, utilisez le zoom et la rotation.</p>
    </div>

    <template #footer>
      <el-button @click="onVisibleChange(false)">Annuler</el-button>
      <el-button type="primary" :loading="exporting" @click="confirm">Valider</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { clampOffsets, coverScale, normalizeRotation, outputSize, type PhotoTransform } from '@/utils/photoEditor'

const props = withDefaults(defineProps<{
  modelValue: boolean
  src: string
  aspect?: 'portrait' | 'square'
  title?: string
  maxEdge?: number
  defaultWhiteBackground?: boolean
}>(), {
  aspect: 'portrait',
  title: 'Modifier la photo',
  maxEdge: 500,
  defaultWhiteBackground: true,
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'confirm', payload: { dataUrl: string; file: File }): void
}>()

const canvasRef = ref<HTMLCanvasElement | null>(null)
const whiteBackground = ref(props.defaultWhiteBackground)
const exporting = ref(false)
const transform = reactive<PhotoTransform>({ rotation: 0, zoom: 1, offsetX: 0, offsetY: 0 })
const image = ref<HTMLImageElement | null>(null)

const display = computed(() => {
  if (props.aspect === 'square') return { width: 300, height: 300 }
  return { width: 300, height: 400 }
})

const dragging = ref(false)
const dragStart = reactive({ x: 0, y: 0, ox: 0, oy: 0 })

function onVisibleChange(value: boolean) {
  emit('update:modelValue', value)
}

function reset() {
  transform.rotation = 0
  transform.zoom = 1
  transform.offsetX = 0
  transform.offsetY = 0
  draw()
}

function rotate(delta: number) {
  transform.rotation = normalizeRotation(transform.rotation + delta)
  transform.offsetX = 0
  transform.offsetY = 0
  draw()
}

function onZoomChange(value: number | number[]) {
  const z = Array.isArray(value) ? Number(value[0]) : Number(value)
  transform.zoom = Math.min(3, Math.max(1, Number.isFinite(z) ? z : 1))
  clampOffsetsNow()
  draw()
}

function clampOffsetsNow() {
  const img = image.value
  if (!img) return
  const frame = display.value
  const c = clampOffsets(transform.offsetX, transform.offsetY,
    { width: img.naturalWidth, height: img.naturalHeight }, frame, transform.rotation, transform.zoom)
  transform.offsetX = c.offsetX
  transform.offsetY = c.offsetY
}

function onPointerDown(ev: PointerEvent) {
  dragging.value = true
  dragStart.x = ev.clientX
  dragStart.y = ev.clientY
  dragStart.ox = transform.offsetX
  dragStart.oy = transform.offsetY
  ;(ev.target as HTMLElement)?.setPointerCapture?.(ev.pointerId)
}

function onPointerMove(ev: PointerEvent) {
  if (!dragging.value) return
  transform.offsetX = dragStart.ox + (ev.clientX - dragStart.x)
  transform.offsetY = dragStart.oy + (ev.clientY - dragStart.y)
  clampOffsetsNow()
  draw()
}

function onPointerUp(ev?: PointerEvent) {
  dragging.value = false
  if (ev) {
    try { (ev.target as HTMLElement)?.releasePointerCapture?.(ev.pointerId) } catch { /* ignore */ }
  }
}

function onWheel(ev: WheelEvent) {
  const next = transform.zoom + (ev.deltaY < 0 ? 0.08 : -0.08)
  onZoomChange(Math.min(3, Math.max(1, next)))
}

function renderTo(ctx: CanvasRenderingContext2D, targetW: number, targetH: number, scaleToTarget: number) {
  const img = image.value
  if (!img) return
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, targetW, targetH)
  const scale = coverScale(
    { width: img.naturalWidth, height: img.naturalHeight },
    display.value,
    transform.rotation
  ) * transform.zoom * scaleToTarget
  ctx.save()
  ctx.translate(targetW / 2 + transform.offsetX * scaleToTarget, targetH / 2 + transform.offsetY * scaleToTarget)
  ctx.rotate((transform.rotation * Math.PI) / 180)
  ctx.drawImage(
    img,
    (-img.naturalWidth * scale) / 2,
    (-img.naturalHeight * scale) / 2,
    img.naturalWidth * scale,
    img.naturalHeight * scale
  )
  ctx.restore()
}

function draw() {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  renderTo(ctx, display.value.width, display.value.height, 1)
}

function loadImage() {
  if (!props.src) return
  const img = new Image()
  img.onload = () => {
    image.value = img
    transform.rotation = 0
    transform.zoom = 1
    transform.offsetX = 0
    transform.offsetY = 0
    nextTick(draw)
  }
  img.onerror = () => { image.value = null }
  img.src = props.src
}

function dataUrlToFile(dataUrl: string, filename: string): File {
  const [meta, b64] = dataUrl.split(',')
  const mime = /data:([^;]+)/.exec(meta)?.[1] || 'image/jpeg'
  const bin = atob(b64 || '')
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new File([bytes], filename, { type: mime })
}

async function confirm() {
  if (!image.value) {
    emit('update:modelValue', false)
    return
  }
  exporting.value = true
  try {
    const out = outputSize(props.aspect, props.maxEdge)
    const canvas = document.createElement('canvas')
    canvas.width = out.width
    canvas.height = out.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas indisponible')
    const scaleToTarget = out.width / display.value.width
    // Le fond blanc est toujours appliqué (JPEG sans transparence) ; l'option
    // "fond blanc" du logo garantit aussi un fond opaque pour les PNG transparents.
    renderTo(ctx, out.width, out.height, scaleToTarget)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9)
    const file = dataUrlToFile(dataUrl, props.aspect === 'square' ? 'logo.jpg' : 'photo.jpg')
    emit('confirm', { dataUrl, file })
    emit('update:modelValue', false)
  } finally {
    exporting.value = false
  }
}

watch(() => props.modelValue, (open) => {
  if (open) {
    whiteBackground.value = props.defaultWhiteBackground
    nextTick(() => { loadImage(); draw() })
  }
})

watch(() => props.src, () => {
  if (props.modelValue) loadImage()
})
</script>

<style scoped>
.photo-editor { display: flex; flex-direction: column; gap: 12px; align-items: center; }
.photo-editor__stage-wrap { background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px; }
.photo-editor__canvas { display: block; cursor: grab; touch-action: none; border-radius: 4px; background: #fff; }
.photo-editor__canvas:active { cursor: grabbing; }
.photo-editor__toolbar { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
.photo-editor__zoom { display: flex; align-items: center; gap: 10px; width: 100%; max-width: 380px; font-size: 12px; color: #475569; }
.photo-editor__zoom :deep(.el-slider) { flex: 1; }
.photo-editor__zoom-value { width: 42px; text-align: right; }
.photo-editor__hint { margin: 0; font-size: 11.5px; color: #64748b; text-align: center; }
</style>
