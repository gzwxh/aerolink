import type { Pod } from 'kubernetes-types/core/v1'

/**
 * 删除 Pod 弹窗里的排查信息：弹窗展示 Node / IP 等几行，按钮一键把完整文本
 * 复制出去。字段一律用 k8s 语义的英文标签，粘到工单/聊天里不依赖界面语言。
 */
export interface PodDeleteInfo {
  /** 复制出去的完整文本，首行是 `Pod: <namespace>/<name>`。 */
  text: string
  /** 弹窗里补充展示的行（不含 Pod 自身，名称/命名空间弹窗里已有）。 */
  lines: Array<{ label: string; value: string }>
}

export function podDeleteInfo(
  pod: Pod | undefined,
  fallback: { name: string; namespace?: string }
): PodDeleteInfo {
  const name = pod?.metadata?.name || fallback.name
  const namespace = pod?.metadata?.namespace || fallback.namespace || ''
  const lines: Array<{ label: string; value: string }> = []

  const status = pod?.status
  if (pod?.spec?.nodeName) {
    lines.push({ label: 'Node', value: pod.spec.nodeName })
  }
  if (status?.phase) {
    lines.push({ label: 'Status', value: status.phase })
  }
  if (status?.podIP) {
    lines.push({ label: 'Pod IP', value: status.podIP })
  }
  if (status?.hostIP) {
    lines.push({ label: 'Node IP', value: status.hostIP })
  }
  if (status?.qosClass) {
    lines.push({ label: 'QoS', value: status.qosClass })
  }
  const restarts = (status?.containerStatuses || []).reduce(
    (sum, container) => sum + (container.restartCount || 0),
    0
  )
  if (restarts > 0) {
    lines.push({ label: 'Restarts', value: String(restarts) })
  }
  const images = [
    ...new Set(
      [...(pod?.spec?.initContainers || []), ...(pod?.spec?.containers || [])]
        .map((container) => container.image)
        .filter((image): image is string => Boolean(image))
    ),
  ]
  if (images.length > 0) {
    lines.push({ label: 'Images', value: images.join(', ') })
  }
  const owner = pod?.metadata?.ownerReferences?.[0]
  if (owner) {
    lines.push({ label: 'Owner', value: `${owner.kind}/${owner.name}` })
  }
  if (pod?.metadata?.creationTimestamp) {
    lines.push({ label: 'Created', value: pod.metadata.creationTimestamp })
  }

  const podLine = namespace ? `${namespace}/${name}` : name
  return {
    text: [
      `Pod: ${podLine}`,
      ...lines.map((line) => `${line.label}: ${line.value}`),
    ].join('\n'),
    lines,
  }
}
