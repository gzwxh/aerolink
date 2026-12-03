import type { Pod } from 'kubernetes-types/core/v1'
import { describe, expect, it } from 'vitest'

import { podDeleteInfo } from './pod-delete-info'

const livePod = () =>
  ({
    metadata: {
      name: 'web-7d9f',
      namespace: 'default',
      creationTimestamp: '2026-12-01T08:00:00Z',
      ownerReferences: [{ kind: 'ReplicaSet', name: 'web-7d9f8c' }],
    },
    spec: {
      nodeName: 'node1',
      initContainers: [{ name: 'init', image: 'busybox:1.36' }],
      containers: [
        { name: 'app', image: 'nginx:1.25' },
        { name: 'sidecar', image: 'nginx:1.25' },
      ],
    },
    status: {
      phase: 'Running',
      podIP: '10.112.63.112',
      hostIP: '10.100.117.8',
      qosClass: 'Burstable',
      containerStatuses: [{ restartCount: 2 }, { restartCount: 1 }],
    },
  }) as unknown as Pod

describe('podDeleteInfo', () => {
  it('复制文本包含 Pod / Node / IP，镜像去重，重启数汇总', () => {
    const info = podDeleteInfo(livePod(), {
      name: 'web-7d9f',
      namespace: 'default',
    })

    expect(info.text).toContain('Pod: default/web-7d9f')
    expect(info.text).toContain('Node: node1')
    expect(info.text).toContain('Node IP: 10.100.117.8')
    expect(info.text).toContain('Pod IP: 10.112.63.112')
    expect(info.text).toContain('Restarts: 3')
    expect(info.text).toContain('Images: busybox:1.36, nginx:1.25')
    expect(info.text).toContain('Owner: ReplicaSet/web-7d9f8c')

    // 弹窗展示行不重复 Pod 自身（名称/命名空间已在删除信息里）。
    expect(info.lines.some((line) => line.label === 'Pod')).toBe(false)
    expect(info.lines[0]).toEqual({ label: 'Node', value: 'node1' })
  })

  it('没有完整 Pod 对象时回退到名称与命名空间', () => {
    const info = podDeleteInfo(undefined, {
      name: 'web-7d9f',
      namespace: 'default',
    })

    expect(info.text).toBe('Pod: default/web-7d9f')
    expect(info.lines).toEqual([])
  })

  it('空值字段不输出，避免复制出一串空行', () => {
    const info = podDeleteInfo(
      {
        metadata: { name: 'bare', namespace: 'default' },
        spec: { containers: [{ name: 'app' }] },
      } as unknown as Pod,
      { name: 'bare', namespace: 'default' }
    )

    expect(info.text).toBe('Pod: default/bare')
  })
})
