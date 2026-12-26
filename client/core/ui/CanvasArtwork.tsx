import React from './react.ts'
import { artworkClicks, artworkFrames, backgroundClick } from './artwork-motion.ts'

type Motif = { dark: boolean; id: string }

// Local coordinates stay valid while the whole artwork sways. Cache the
// path samples until resize and let the compositor move a soft patch of light.
function useArtworkMotion(accent: string, dark: boolean) {
  const ref = React.useRef(null)
  React.useEffect(() => {
    const box: HTMLElement = ref.current
    if (!box?.querySelector || typeof ResizeObserver === 'undefined') return
    const glow = box.querySelector<HTMLElement>('.ab-edge-glow')
    const root = box.closest<HTMLElement>('.ab-root')
    if (!glow?.animate || !root || !box.animate) return
    const paths = Array.from(box.querySelectorAll<SVGPathElement>('[data-flight]'))
    const samples = new Map<SVGPathElement, Keyframe[]>()
    let flight: Animation | undefined
    let motion: Animation | undefined
    let timer: ReturnType<typeof setTimeout>
    let index = 0
    let reverse = Math.random() < .5
    let frame = 0, x = 0, y = 0
    const dodge = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || flight?.playState !== 'running') return
      x = event.clientX
      y = event.clientY
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (flight?.playState !== 'running') return
        const rect = glow.getBoundingClientRect()
        if (Math.hypot(x - rect.left - rect.width / 2, y - rect.top - rect.height / 2) <= 76)
          flight.cancel()
      })
    }
    function launch() {
      const cycle = accent === 'coffee' ? 2 : 1
      const offset = accent === 'coffee' ? angle / 30 : accent === 'mono' ? angle / 60 : 0
      const path = paths[(index % cycle + paths.length - offset) % paths.length]
      if (!path || !box.clientWidth || !glow || document.hidden) return
      let frames = samples.get(path)
      if (!frames) {
        const matrix = path.getCTM()
        if (!matrix) return
        const length = path.getTotalLength()
        frames = Array.from({ length: 101 }, (_, i) => {
          const t = i / 100
          const point = path.getPointAtLength(length * t).matrixTransform(matrix)
          return {
            transform: 'translate3d(' + point.x + 'px,' + point.y + 'px,0)',
            opacity: Math.min(.32, t * 2.4, (1 - t) * 2.4),
          }
        })
        samples.set(path, frames)
      }
      glow.style.color = path.getAttribute('color')!
      const duration = Number(path.dataset.flight) * 1000
      flight = glow.animate(frames, { duration, direction: reverse ? 'reverse' : 'normal' })
      if (++index % cycle === 0) reverse = !reverse
      timer = setTimeout(launch, duration + 22000 + Math.random() * 18000)
    }
    const tapped = artworkClicks()
    let angle = 0
    const react = (event: MouseEvent) => {
      if (document.hidden || !tapped(performance.now(), backgroundClick(event))) return
      const next = artworkFrames(accent, angle)
      angle = next.angle
      motion?.cancel()
      motion = box.animate(next.transforms.map(transform => ({
        transform, easing: 'cubic-bezier(.4,0,.25,1)',
      })), { duration: next.duration, fill: 'forwards' })
      if (accent === 'mono' || accent === 'coffee') {
        // Resume the light on the arms now facing the viewport.
        flight?.cancel()
        clearTimeout(timer)
        timer = setTimeout(launch, next.duration + 12000)
      }
      motion.onfinish = () => {
        box.style.transform = angle ? 'rotate(' + angle + 'deg)' : ''
        motion?.cancel()
      }
    }
    const reset = () => {
      flight?.cancel()
      clearTimeout(timer)
      if (!document.hidden) timer = setTimeout(launch, 4000)
    }
    const observer = new ResizeObserver(() => { samples.clear(); reset() })
    observer.observe(box)
    root.addEventListener('pointermove', dodge, { passive: true, capture: true })
    root.addEventListener('click', react, true)
    document.addEventListener('visibilitychange', reset)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', reset)
      root.removeEventListener('click', react, true)
      root.removeEventListener('pointermove', dodge, true)
      if (frame) cancelAnimationFrame(frame)
      box.style.transform = ''
      clearTimeout(timer)
      flight?.cancel()
      motion?.cancel()
    }
  }, [accent, dark])
  return ref
}

function Whale({ dark, id }: Motif) {
  const fin = dark
    ? 'M1052 1080 Q1081 1021 1090 988 C976 909 943 803 1000 720 Q1025 685 1039 718 C1077 832 1153 778 1184 888 C1280 789 1332 872 1404 782 C1467 714 1453 892 1365 950 C1279 1015 1211 996 1190 1015 Q1177 1025 1170 1082Z'
    : 'M1034 1080 Q1062 1034 1074 990 C964 917 905 812 979 710 Q1006 666 1026 720 C1063 822 1150 770 1177 885 C1262 788 1333 865 1412 764 C1463 705 1477 864 1371 947 C1286 1019 1207 998 1186 1020 Q1171 1032 1163 1082Z'
  return (
    <>
      <defs>
        <linearGradient id={id} x2=".4" y2="1">
          <stop stopColor={dark ? '#191f29' : '#f3f6fc'} />
          <stop offset="1" stopColor={dark ? '#151b25' : '#f9fafe'} />
        </linearGradient>
        <linearGradient id={id + 'edge'} x2=".2" y2="1">
          <stop stopColor={dark ? '#88baff' : 'white'} />
          <stop offset=".33" stopColor={dark ? '#4268a2' : 'white'} stopOpacity={dark ? 0 : 1} />
          <stop offset="1" stopColor={dark ? '#182233' : '#c1d4f3'} stopOpacity=".3" />
        </linearGradient>
      </defs>
      <path className="ab-fin" d={fin} fill={'url(#' + id + ')'} stroke={'url(#' + id + 'edge)'} strokeWidth={dark ? 1.6 : 3} />
      <path d={fin} data-flight="15" visibility="hidden" color={dark ? "#88caff" : "#497fde"} />
      {dark && <path d="M1052 1080 Q1081 1021 1090 988" stroke="#5674a0" opacity=".7" strokeWidth="1.5" fill="none" />}
      {dark && <path d="M1184 888 C1280 789 1332 872 1404 782 Q1424 758 1436 767"
        stroke="#779ed4" opacity=".82" strokeWidth="1.4" fill="none" />}
    </>
  )
}

// A ribbon with a bevel on each end where it tucks under its neighbour.
// Rotating this outline by 60° keeps all six joins and the central hexagon aligned.
const ribbon = [
  'M-38 4 V-51.96 A8 8 0 0 1 -34 -58.89 L20 -90.07',
  'A52.57 52.57 0 0 1 94.3 -23.35 L80.3 -31.43',
  'A36.57 36.57 0 0 0 28 -76.21 L-22 -47.34 V13.2 Z',
].join(' ')

function Ribbons({ dark, id }: Motif) {
  return (
    <>
      <defs>
        <linearGradient id={id} x1=".35" y1="1" x2=".5" y2="0">
          <stop stopColor={dark ? '#101013' : '#dedee5'} />
          <stop offset=".18" stopColor={dark ? '#1e1e21' : '#f8f8fa'} />
          <stop offset=".45" stopColor={dark ? '#28282b' : '#ededf1'} />
          <stop offset="1" stopColor={dark ? '#1d1d20' : '#ffffff'} />
        </linearGradient>
      </defs>
      <g className="ab-ribbons" transform="translate(1450 1045) scale(3.12)"
        fill={'url(#' + id + ')'}>
        {[0, 60, 120, 180, 240, 300].map(angle => (
          <path key={angle} transform={'rotate(' + angle + ')'} d={ribbon} />
        ))}
      </g>
      <g transform="translate(1450 1045) scale(3.12)">
        {[0, 60, 120, 180, 240, 300].map(angle => <path key={angle} transform={'rotate(' + angle + ')'} visibility="hidden" data-flight="9" color={dark ? '#efefff' : '#737389'}
          d="M-94.3 23.35 A52.57 52.57 0 0 1 -67.37 -69.99 A52.57 52.57 0 0 1 26.93 -93.34" />)}
      </g>
    </>
  )
}

function Arc({ dark, id }: Motif) {
  const edge = 'M1028 1064 C1267 987 1275 722 1478 718'
  const wave = edge + ' C1635 715 1705 860 1820 980 L1820 1160 C1670 1020 1615 849 1478 860 C1355 875 1296 1001 1188 1064Z'
  return (
    <>
      <defs>
        <linearGradient id={id} x1=".68" y1=".56" x2=".43" y2=".05">
          <stop stopColor={dark ? '#1c2437' : '#d9e7fe'} />
          <stop offset=".65" stopColor={dark ? '#243332' : '#e2f0ed'} />
          <stop offset="1" stopColor={dark ? '#444632' : '#ebf0dd'} />
        </linearGradient>
        <radialGradient id={id + 'glow'} cx="1" cy="0" r=".5">
          <stop stopColor={dark ? '#4c3331' : '#ffe5e0'} />
          <stop offset="1" stopColor={dark ? '#322438' : '#efddf6'} stopOpacity="0" />
        </radialGradient>
      </defs>
      <g className="ab-wave">
        <path fill={'url(#' + id + ')'} d={wave} />
        <path fill={'url(#' + id + 'glow)'} d={wave} />
      </g>
      <path visibility="hidden" d={edge + ' C1635 715 1705 860 1820 980'} data-flight="9" color={dark ? '#a2eaff' : '#5588ef'} />
    </>
  )
}

function Rays({ dark, id }: Motif) {
  const arms = [[1100,80],[620,42],[910,64],[760,48],[980,74],[648,51],
    [1080,72],[710,52],[900,60],[800,56],[1050,75],[680,46]]
  const grain = 'url(#' + id + ')'
  return (
    <>
      <defs>
        <pattern id={id} patternUnits="userSpaceOnUse" width="32" height="29" patternTransform="rotate(24) scale(.56)">
          <path fill="none" d="M0 6Q9 3 11 10T22 14Q26 6 32 6M9 29Q7 16 1 17M9 0Q14 9 20 4M28 17Q19 18 19 27"
            stroke="#fff4df" strokeOpacity=".065" />
          <path fill="none" d="M0 8Q8 5 10 12T23 16Q25 10 32 8M21 28Q28 25 29 19M0 19Q7 22 9 28"
            stroke="#512519" strokeOpacity=".045" />
        </pattern>
      </defs>
      <g transform="translate(1676 1169)">
        {arms.map(([length, width], i) => {
          const line = 'M0 0 H-' + length
          const edge = 'M-145 0 H-' + length
          return <g key={i} transform={'rotate(' + (22.5 + i * 30) + ')'} strokeLinecap="round" strokeWidth={width}>
            <path d={line} stroke={i % 2 ? (dark ? '#613a2d' : '#e59a7f') : (dark ? '#884f3b' : '#f6b58b')} />
            <path d={line} stroke={grain} />
            <path visibility="hidden" d={edge} data-flight={i % 2 ? '7' : '12'} color={dark ? '#ffc597' : '#bd5e3c'} />
          </g>
        })}
      </g>
    </>
  )
}

// The artwork shares the 1478 × 1064 design coordinates. Render just its lower-right crop.
const motifs = { ocean: Whale, mono: Ribbons, ink: Arc, coffee: Rays }
export function CanvasArtwork({ accent, dark }: { accent: string; dark: boolean }) {
  const ref = useArtworkMotion(accent, dark)
  const id = 'ab-motif-' + React.useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const Shape = motifs[accent as keyof typeof motifs] ?? Whale
  return (
    <div ref={ref} className="ab-canvas-motif" data-motif={accent} aria-hidden="true">
      <svg viewBox="578 664 900 400" preserveAspectRatio="xMaxYMax meet" focusable="false">
        <Shape dark={dark} id={id} />
      </svg>
      <i className="ab-edge-glow" />
    </div>
  )
}
