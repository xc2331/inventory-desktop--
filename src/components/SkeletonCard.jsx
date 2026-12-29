// 加载骨架屏：与 ItemCard 结构一致。
// 纯 CSS 动画（骨架呼吸 + shimmer 流光，见 index.css .skel-block），可被 .no-anim 一键禁用。

export default function SkeletonCard({ index = 0 }) {
  return (
    <div
      className="card relative overflow-hidden"
      style={{ animationDelay: `${index * 0.08}s` }}
    >
      {/* 图片区域骨架 */}
      <div className="relative aspect-[4/3] w-full bg-bg">
        <div className="skel-block absolute inset-0" />
      </div>

      {/* 内容区骨架 */}
      <div className="flex flex-col gap-2.5 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="skel-block h-4 w-[60%]" />
          <div className="skel-block h-3 w-10" />
        </div>
        <div className="skel-block h-3 w-28" />
        <div className="mt-3 flex items-center gap-1">
          <div className="skel-block h-7 w-7 rounded-sm" />
          <div className="skel-block h-5 w-9" />
          <div className="skel-block h-7 w-7 rounded-sm" />
        </div>
      </div>
    </div>
  )
}
