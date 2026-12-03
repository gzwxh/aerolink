/// <reference types="@testing-library/jest-dom" />
import { createColumnHelper } from '@tanstack/react-table'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ResourceTable } from './resource-table'

// --- mock ---

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      const map: Record<string, string> = {
        'resourceTable.confirmDeletion': 'Confirm Deletion',
        'resourceTable.confirmDeletionMessage': `Delete ${opts?.count} ${opts?.resourceName}?`,
        // 批量删除改用共用的 ResourceBatchActionDialog 后用到的键
        'resourceTable.processingProgress': `Processing... (${opts?.done}/${opts?.total})`,
        // batchDeleteTypeCount 不映射：测试靠键名就能稳定拿到确认输入框。
        'resourceTable.batchDeleteSystemNamespaceWarning': `System namespaces: ${opts?.namespaces}`,
        'resourceTable.batchActions.resourcesLabel': 'Resources to act on',
        'resourceTable.batchActionPartialResult': `Done ${opts?.succeeded}/${opts?.total}`,
        'resourceTable.failedResources': `${opts?.count} failed`,
        'resourceTable.batchActionSuccess': `Done ${opts?.count}`,
        'common.actions.cancel': 'Cancel',
        'common.actions.delete': 'Delete',
        'common.actions.retry': 'Retry',
        'resourceTable.partialDataError': 'Data refresh failed',
        'resourceTable.namespace': 'Namespace',
        'resourceTable.selectAllRows': 'Select all',
        'resourceTable.selectRow': 'Select row',
        'resourceTable.selectGroupRows': 'Select group rows',
      }
      return map[key] ?? key
    },
    i18n: { language: 'en' },
  }),
}))

const mockDeleteResource = vi.fn()
vi.mock('@/lib/api', () => ({
  deleteResource: (...args: unknown[]) => mockDeleteResource(...args),
  useResources: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useResourcesWatch: () => ({ data: undefined, isConnected: false }),
}))

vi.mock('@/lib/resource-catalog', () => ({
  getResourceMetadata: () => null,
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const { mockDownloadCsv, mockDownloadJson } = vi.hoisted(() => ({
  mockDownloadCsv: vi.fn(),
  mockDownloadJson: vi.fn(),
}))
vi.mock('@/lib/table-export', () => ({
  downloadCsv: (...args: unknown[]) => mockDownloadCsv(...args),
  downloadJson: (...args: unknown[]) => mockDownloadJson(...args),
  DEFAULT_TABLE_EXPORT_FORMATS: ['csv', 'json'],
}))

vi.mock('@/lib/current-cluster', () => ({
  getClusterScopedStorageKey: (key: string) => key,
  getCurrentCluster: () => null,
}))

vi.mock('@/hooks/use-cluster', () => ({
  useCluster: () => ({ currentCluster: 'test-cluster' }),
}))

// 表格用这些 hook 控制操作入口；下面的测试只覆盖
// 删除进度，因此所有权限都授予。
vi.mock('@/hooks/use-can', () => ({
  useCan: () => () => true,
  useCanAnyNamespace: () => () => true,
}))

// fakeRows 通过 vi.hoisted 定义在工厂内部，这样当 vi.mock 被提升到
// 变量声明之前时它仍然可用
const { fakeRows, tableData, tableFlags } = vi.hoisted(() => {
  type Row = { metadata: { name: string; namespace?: string; uid?: string } }
  const fakeRows: Row[] = [
    { metadata: { name: 'svc-1', namespace: 'default', uid: 'uid-1' } },
    { metadata: { name: 'svc-2', namespace: 'default', uid: 'uid-2' } },
    { metadata: { name: 'svc-3', namespace: 'default', uid: 'uid-3' } },
  ]
  return {
    fakeRows,
    // 可变的数据源：分组测试会替换成自己的行
    tableData: { rows: fakeRows as Row[] },
    // 错误路径测试用：isError 打开后已加载的行仍应可见，并出现可重试的横幅。
    tableFlags: { isError: false, refetch: vi.fn() },
  }
})

vi.mock('@/hooks/use-resource-table-data', () => ({
  useResourceTableData: () => {
    return {
      resourceType: 'services',
      data: tableData.rows,
      isLoading: false,
      isError: tableFlags.isError,
      error: tableFlags.isError ? new Error('boom') : null,
      refetch: tableFlags.refetch,
      isConnected: false,
    }
  },
}))

// --- 辅助工具 ---

type Row = { metadata: { name: string; namespace?: string; uid?: string } }

const columnHelper = createColumnHelper<Row>()
const columns = [columnHelper.accessor('metadata.name', { header: 'Name' })]

function renderTable() {
  return render(
    <ResourceTable<Row>
      resourceName="services"
      columns={columns}
      clusterScope={true}
    />
  )
}

// --- 测试 ---

// 批量删除现在要求逐字输入对象个数才放行（验收台账 D-159）。
async function typeBatchCount(
  user: ReturnType<typeof userEvent.setup>,
  count: number
) {
  await user.type(
    screen.getByLabelText('resourceTable.batchDeleteTypeCount'),
    String(count)
  )
}

describe('ResourceTable partial data error', () => {
  afterEach(() => {
    tableFlags.isError = false
    tableFlags.refetch.mockClear()
  })

  // 回归：追加 / 刷新失败时，已加载的数据不能被整页错误替换——
  // 行保持可见，表格上方出现可重试的横幅。
  it('keeps loaded rows visible with a retry banner when refresh fails', async () => {
    tableFlags.isError = true
    renderTable()

    expect(await screen.findByText('svc-1')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Data refresh failed')

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(tableFlags.refetch).toHaveBeenCalled()
  })
})

describe('ResourceTable batch delete progress', () => {
  it('shows Processing... (0/N) immediately when delete starts and promises are pending', async () => {
    let resolveAll!: () => void
    const blocker = new Promise<void>((res) => {
      resolveAll = res
    })
    mockDeleteResource.mockReturnValue(blocker)

    renderTable()
    const user = userEvent.setup()

    const selectAll = screen.getByRole('checkbox', { name: /select all/i })
    await user.click(selectAll)

    const deleteBtn = await screen.findByRole('button', { name: /delete/i })
    await user.click(deleteBtn)

    const confirmBtn = await screen.findByRole('button', { name: /^delete$/i })
    // 没输入对象个数前不放行（验收台账 D-159）。
    expect(confirmBtn).toBeDisabled()
    await typeBatchCount(user, 3)
    await user.click(confirmBtn)

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /processing\.\.\. \(0\/3\)/i })
      ).toBeInTheDocument()
    })

    resolveAll()
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
  })

  it('确认对象个数可以一键输入', async () => {
    renderTable()
    const user = userEvent.setup()

    await user.click(screen.getByRole('checkbox', { name: /select all/i }))
    await user.click(await screen.findByRole('button', { name: /delete/i }))

    const input = screen.getByLabelText('resourceTable.batchDeleteTypeCount')
    const confirmBtn = screen.getByRole('button', { name: /^delete$/i })
    expect(input).toHaveValue('')
    expect(confirmBtn).toBeDisabled()

    await user.click(
      screen.getByRole('button', {
        name: 'deleteConfirmation.fillConfirmName',
      })
    )

    expect(input).toHaveValue('3')
    expect(confirmBtn).toBeEnabled()
  })

  it('increments the done count as individual deletions complete', async () => {
    const resolvers: Array<() => void> = []
    mockDeleteResource.mockImplementation(
      () => new Promise<void>((res) => resolvers.push(res))
    )

    renderTable()
    const user = userEvent.setup()

    const selectAll = screen.getByRole('checkbox', { name: /select all/i })
    await user.click(selectAll)

    const deleteBtn = await screen.findByRole('button', { name: /delete/i })
    await user.click(deleteBtn)

    await typeBatchCount(user, 3)
    await user.click(screen.getByRole('button', { name: /^delete$/i }))

    resolvers[0]()
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /processing\.\.\. \(1\/3\)/i })
      ).toBeInTheDocument()
    })

    resolvers[1]()
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /processing\.\.\. \(2\/3\)/i })
      ).toBeInTheDocument()
    })

    resolvers[2]()
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
  })

  // 回归（验收台账 D-159）：原先失败被 Promise.allSettled 吞掉——弹窗直接关闭、
  // 什么也不说，用户以为全删成功了。现在失败要逐条列出对象名与原因，并且不关窗。
  it('counts failed deletions toward the progress total and lists them by name', async () => {
    const resolvers: Array<{
      resolve: () => void
      reject: (e: Error) => void
    }> = []
    mockDeleteResource.mockImplementation(
      () =>
        new Promise<void>((resolve, reject) =>
          resolvers.push({ resolve, reject })
        )
    )

    renderTable()
    const user = userEvent.setup()

    const selectAll = screen.getByRole('checkbox', { name: /select all/i })
    await user.click(selectAll)

    const deleteBtn = await screen.findByRole('button', { name: /delete/i })
    await user.click(deleteBtn)

    await typeBatchCount(user, 3)
    await user.click(screen.getByRole('button', { name: /^delete$/i }))

    resolvers[0].reject(new Error('forbidden'))
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /processing\.\.\. \(1\/3\)/i })
      ).toBeInTheDocument()
    })

    resolvers[1].resolve()
    resolvers[2].resolve()

    // 失败项带着 namespace/name 留在弹窗里，弹窗不自动关闭
    const panel = await screen.findByRole('alert')
    expect(panel).toHaveTextContent('Done 2/3')
    expect(panel).toHaveTextContent('1 failed')
    expect(within(panel).getByText(/default\/svc-1/)).toBeInTheDocument()
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })
})

describe('ResourceTable 批量删除的把关（验收台账 D-159）', () => {
  const mixedRows: Row[] = [
    { metadata: { name: 'pod-a', namespace: 'kube-system', uid: 'm-1' } },
    { metadata: { name: 'pod-b', namespace: 'team-a', uid: 'm-2' } },
  ]

  beforeEach(() => {
    tableData.rows = mixedRows
    mockDeleteResource.mockResolvedValue(undefined)
  })

  afterEach(() => {
    tableData.rows = fakeRows
  })

  // 跨命名空间“全选”时，确认框不能只报个“删 2 个吗”：必须列出对象名，
  // 并把落在系统命名空间里的那部分单独点出来。
  it('列出将被删除的对象名与系统命名空间告警', async () => {
    renderTable()
    const user = userEvent.setup()

    await user.click(screen.getByRole('checkbox', { name: /select all/i }))
    await user.click(await screen.findByRole('button', { name: /delete/i }))

    expect(await screen.findByText('kube-system/pod-a')).toBeInTheDocument()
    expect(screen.getByText('team-a/pod-b')).toBeInTheDocument()
    expect(
      screen.getByText('System namespaces: kube-system')
    ).toBeInTheDocument()
  })

  it('未逐字输入个数不放行，输入对了才放行', async () => {
    renderTable()
    const user = userEvent.setup()

    await user.click(screen.getByRole('checkbox', { name: /select all/i }))
    await user.click(await screen.findByRole('button', { name: /delete/i }))

    const confirmBtn = await screen.findByRole('button', { name: /^delete$/i })
    expect(confirmBtn).toBeDisabled()

    // 填错个数也算没确认
    await user.type(
      screen.getByLabelText('resourceTable.batchDeleteTypeCount'),
      '3'
    )
    expect(confirmBtn).toBeDisabled()

    await user.clear(
      screen.getByLabelText('resourceTable.batchDeleteTypeCount')
    )
    await user.type(
      screen.getByLabelText('resourceTable.batchDeleteTypeCount'),
      '2'
    )
    expect(confirmBtn).toBeEnabled()

    await user.click(confirmBtn)
    await waitFor(() => {
      expect(mockDeleteResource).toHaveBeenCalledTimes(2)
    })
    expect(mockDeleteResource).toHaveBeenCalledWith(
      'services',
      'pod-a',
      'kube-system'
    )
  })

  it('不含系统命名空间时不给告警（不把常规批量带成惊弓之鸟）', async () => {
    tableData.rows = [
      { metadata: { name: 'pod-c', namespace: 'team-a', uid: 'm-3' } },
    ]
    renderTable()
    const user = userEvent.setup()

    await user.click(screen.getByRole('checkbox', { name: /select all/i }))
    await user.click(await screen.findByRole('button', { name: /delete/i }))

    expect(await screen.findByText('team-a/pod-c')).toBeInTheDocument()
    expect(screen.queryByText(/System namespaces/)).not.toBeInTheDocument()
  })
})

describe('ResourceTable page jump', () => {
  // 45 行 / 每页 20 行 = 3 页，够验证跳转与越界夹取。
  const manyRows = Array.from({ length: 45 }, (_, index) => ({
    metadata: { name: `svc-${index + 1}`, uid: `uid-${index + 1}` },
  }))

  beforeEach(() => {
    tableData.rows = manyRows
    localStorage.clear()
  })

  afterEach(() => {
    tableData.rows = fakeRows
    localStorage.clear()
  })

  it('jumps to the page typed in the footer input and clamps out-of-range values', async () => {
    renderTable()
    const user = userEvent.setup()

    expect(screen.getByText('svc-1')).toBeInTheDocument()
    expect(screen.queryByText('svc-21')).not.toBeInTheDocument()

    const input = screen.getByLabelText('common.pagination.jumpToLabel')
    await user.type(input, '2{Enter}')
    await waitFor(() => {
      expect(screen.getByText('svc-21')).toBeInTheDocument()
    })

    // 超出总页数时落到最后一页
    await user.type(input, '99{Enter}')
    await waitFor(() => {
      expect(screen.getByText('svc-41')).toBeInTheDocument()
    })
    expect(screen.queryByText('svc-21')).not.toBeInTheDocument()
  })
})

describe('ResourceTable grouping', () => {
  const groupedRows = [
    { metadata: { name: 'ns-apisix', uid: 'g-1' } },
    { metadata: { name: 'ns-loki', uid: 'g-2' } },
    { metadata: { name: 'kube-system', uid: 'g-3' } },
  ]

  const groupingColumns = [
    columnHelper.accessor('metadata.name', { header: 'Name' }),
    columnHelper.accessor(
      (row: Row) => (row.metadata.name === 'kube-system' ? '' : 'press'),
      { id: 'bindingGroup', header: 'Binding Group' }
    ),
  ]

  beforeEach(() => {
    tableData.rows = groupedRows
    localStorage.clear()
  })

  afterEach(() => {
    tableData.rows = fakeRows
    localStorage.clear()
  })

  function renderGroupedTable() {
    return render(
      <ResourceTable<Row>
        resourceName="services"
        columns={groupingColumns}
        clusterScope={true}
        grouping={{
          columnId: 'bindingGroup',
          renderGroupHeader: (value, count) =>
            `${value || 'Unbound'} (${count})`,
        }}
      />
    )
  }

  it('renders a full-width group header row before each group', () => {
    renderGroupedTable()

    // 组标题行：绑定值相同的资源归入同一组，未绑定（空值）单独一组
    expect(screen.getByText('press (2)')).toBeInTheDocument()
    expect(screen.getByText('Unbound (1)')).toBeInTheDocument()
    // 组内资源行正常渲染
    expect(screen.getByText('ns-apisix')).toBeInTheDocument()
    expect(screen.getByText('ns-loki')).toBeInTheDocument()
    expect(screen.getByText('kube-system')).toBeInTheDocument()
  })

  it('re-groups when the grouping accessor resolves different values', () => {
    // 模拟 /namespaces 页：绑定组映射是异步加载的，accessor 用闭包捕获它。
    // 映射到位后 data 引用不变、只有 columns 引用变化，若分组 row model 不
    // 随之重算，组标题会停留在「全部未绑定」的旧值上。
    const bindingOf = new Map<string, string>()
    const makeColumns = () => [
      columnHelper.accessor('metadata.name', { header: 'Name' }),
      columnHelper.accessor((row) => bindingOf.get(row.metadata.name) ?? '', {
        id: 'bindingGroup',
        header: 'Binding Group',
      }),
    ]
    const view = render(
      <ResourceTable<Row>
        resourceName="services"
        columns={makeColumns()}
        clusterScope={true}
        grouping={{
          columnId: 'bindingGroup',
          renderGroupHeader: (value, count) =>
            `${value || 'Unbound'} (${count})`,
        }}
      />
    )

    // 映射尚未加载完成：所有资源都归入「未绑定」
    expect(screen.getByText('Unbound (3)')).toBeInTheDocument()

    // 映射加载完成，columns 引用随闭包一起重建
    bindingOf.set('ns-apisix', 'press')
    bindingOf.set('ns-loki', 'press')
    view.rerender(
      <ResourceTable<Row>
        resourceName="services"
        columns={makeColumns()}
        clusterScope={true}
        grouping={{
          columnId: 'bindingGroup',
          renderGroupHeader: (value, count) =>
            `${value || 'Unbound'} (${count})`,
        }}
      />
    )

    expect(screen.getByText('press (2)')).toBeInTheDocument()
    expect(screen.getByText('Unbound (1)')).toBeInTheDocument()
  })

  // 回归：分组列的 accessor 闭包捕获异步数据（如 /namespaces 的权限绑定
  // 映射）时，映射到位只会让 columns 引用变化、data 引用不变，TanStack
  // 的分组 row model 不感知列定义变化、不会重算，分组会停留在旧值。
  // data 必须随 columns 一起失效，强制用新取值函数重新分组。
  it('regroups when the grouping column accessor starts returning values', () => {
    const columnsBefore = [
      columnHelper.accessor('metadata.name', { header: 'Name' }),
      // 绑定映射尚未加载：所有行都是「未绑定」
      columnHelper.accessor(() => '', {
        id: 'bindingGroup',
        header: 'Binding Group',
      }),
    ]
    const columnsAfter = [
      columnHelper.accessor('metadata.name', { header: 'Name' }),
      // 映射到达：只有 ns-apisix 归入 grp
      columnHelper.accessor(
        (row: Row) => (row.metadata.name === 'ns-apisix' ? 'grp' : ''),
        {
          id: 'bindingGroup',
          header: 'Binding Group',
        }
      ),
    ]
    const grouping = {
      columnId: 'bindingGroup',
      renderGroupHeader: (value: string, count: number) =>
        `${value || 'Unbound'} (${count})`,
    }

    const { rerender } = render(
      <ResourceTable<Row>
        resourceName="services"
        columns={columnsBefore}
        clusterScope={true}
        grouping={grouping}
      />
    )
    expect(screen.getByText('Unbound (3)')).toBeInTheDocument()

    rerender(
      <ResourceTable<Row>
        resourceName="services"
        columns={columnsAfter}
        clusterScope={true}
        grouping={grouping}
      />
    )
    expect(screen.getByText('grp (1)')).toBeInTheDocument()
    expect(screen.getByText('Unbound (2)')).toBeInTheDocument()
  })

  it('select-all only counts resource rows, not group header rows', async () => {
    renderGroupedTable()
    const user = userEvent.setup()

    await user.click(screen.getByRole('checkbox', { name: /select all/i }))
    await user.click(screen.getByRole('button', { name: /delete/i }))

    // 3 个资源行被选中，组标题行不参与勾选（否则会数出 5 行）
    expect(await screen.findByText('Delete 3 services?')).toBeInTheDocument()
  })

  // 回归：v8 会把分组列强制排到列首，勾选列被挤到第二位。分组模式下
  // 勾选列必须钉在最前，表头与数据行的第一个单元格都是复选框。
  it('keeps the select column first in grouped mode', () => {
    renderGroupedTable()

    const headers = screen.getAllByRole('columnheader')
    expect(
      within(headers[0]).getByRole('checkbox', { name: /select all/i })
    ).toBeInTheDocument()
  })

  it('group header checkbox selects only the rows of that group', async () => {
    renderGroupedTable()
    const user = userEvent.setup()

    // 第一组是 press（ns-apisix、ns-loki），勾选组标题行只选中组内两行
    const groupCheckbox = screen.getAllByRole('checkbox', {
      name: /select group rows/i,
    })[0]
    await user.click(groupCheckbox)
    await user.click(screen.getByRole('button', { name: /delete/i }))

    expect(await screen.findByText('Delete 2 services?')).toBeInTheDocument()
  })

  // 回归：列可见性偏好存在 localStorage 里，且优先于页面声明的
  // defaultHiddenColumns。用户（或在某一列被改为默认隐藏之前）留下的「可见」
  // 偏好会让分组列在每一行里重复一遍组标题已经给出的值。分组列必须按分组依据
  // 强制隐藏，并同时从齿轮菜单里摘掉——它的开关已经切不动了。
  it('hides the grouping column even if the saved preference shows it', async () => {
    localStorage.setItem(
      '-services-columnVisibility',
      JSON.stringify({ bindingGroup: true })
    )
    renderGroupedTable()

    // 组标题照旧给出分组值，资源行里不再重复
    expect(screen.getByText('press (2)')).toBeInTheDocument()
    expect(screen.queryByText('press')).not.toBeInTheDocument()

    const user = userEvent.setup()
    await user.click(
      screen.getByRole('button', { name: 'resourceTable.toggleColumns' })
    )
    expect(
      screen.getByRole('menuitemcheckbox', { name: 'Name' })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitemcheckbox', { name: 'Binding Group' })
    ).not.toBeInTheDocument()
  })
})

describe('ResourceTable external data mode', () => {
  const externalRows: Row[] = [
    { metadata: { name: 'pod-1', namespace: 'aerolink', uid: 'ext-1' } },
    { metadata: { name: 'pod-2', namespace: 'aerolink', uid: 'ext-2' } },
  ]

  function renderExternalTable() {
    return render(
      <ResourceTable<Row>
        resourceName="Pods"
        resourceType="pods"
        columns={columns}
        clusterScope={true}
        data={externalRows}
      />
    )
  }

  it('renders rows passed via data and ignores what its own hook returns', () => {
    // hook 的 mock 返回的是 svc-* 行；外部数据模式下必须只显示传入的行
    renderExternalTable()

    expect(screen.getByText('pod-1')).toBeInTheDocument()
    expect(screen.getByText('pod-2')).toBeInTheDocument()
    expect(screen.queryByText('svc-1')).not.toBeInTheDocument()
  })

  // 回归：外部数据模式的嵌入表格（详情页 Pod tab）以 clusterScope=true
  // 隐藏命名空间选择器，批量删除必须按行上的 metadata.namespace 定位，
  // 否则会打到集群级路径（/_all/:name）导致名字空间资源删除失败。
  it('batch delete targets each row namespace in external mode', async () => {
    mockDeleteResource.mockResolvedValue(undefined)
    renderExternalTable()
    const user = userEvent.setup()

    await user.click(screen.getByRole('checkbox', { name: /select all/i }))
    await user.click(await screen.findByRole('button', { name: /delete/i }))
    await typeBatchCount(user, 2)
    await user.click(await screen.findByRole('button', { name: /^delete$/i }))

    await waitFor(() => {
      expect(mockDeleteResource).toHaveBeenCalledTimes(2)
    })
    expect(mockDeleteResource).toHaveBeenCalledWith('pods', 'pod-1', 'aerolink')
    expect(mockDeleteResource).toHaveBeenCalledWith('pods', 'pod-2', 'aerolink')
  })
})

describe('ResourceTable export menu', () => {
  beforeEach(() => {
    localStorage.clear()
    mockDownloadCsv.mockClear()
    mockDownloadJson.mockClear()
  })

  afterEach(() => {
    tableData.rows = fakeRows
  })

  function renderExportableTable() {
    return render(
      <ResourceTable<Row>
        resourceName="services"
        columns={columns}
        clusterScope={true}
        exportData={{ fileName: 'services' }}
      />
    )
  }

  async function clickExport(
    user: ReturnType<typeof userEvent.setup>,
    range: 'downloadAll' | 'downloadSelected',
    format: 'csv' | 'json'
  ) {
    await user.click(
      screen.getByRole('button', { name: 'resourceTable.download' })
    )
    // 菜单项文字只有格式名，范围在分组标题与 aria-label 里
    await user.click(
      await screen.findByRole('menuitem', {
        name: `resourceTable.${range} · resourceTable.exportFormats.${format}`,
      })
    )
  }

  it('exports the visible columns of every filtered row as CSV', async () => {
    renderExportableTable()
    const user = userEvent.setup()
    await clickExport(user, 'downloadAll', 'csv')

    expect(mockDownloadCsv).toHaveBeenCalledTimes(1)
    const [fileName, headers, rows] = mockDownloadCsv.mock.calls[0]
    expect(fileName).toMatch(/^services-\d{4}-\d{2}-\d{2}$/)
    // 勾选列（select）没有取值函数，不进入导出
    expect(headers).toEqual(['Name'])
    expect(rows).toEqual([['svc-1'], ['svc-2'], ['svc-3']])
  })

  it('exports only the checked rows as JSON', async () => {
    renderExportableTable()
    const user = userEvent.setup()

    await user.click(
      screen.getAllByRole('checkbox', { name: /select row/i })[0]
    )
    await clickExport(user, 'downloadSelected', 'json')

    expect(mockDownloadJson).toHaveBeenCalledTimes(1)
    const [fileName, headers, rows] = mockDownloadJson.mock.calls[0]
    // 与「全部」区分开，避免两次下载同名文件
    expect(fileName).toMatch(/-selected$/)
    // JSON 与 CSV 同源：列标题 + 该行展示值，不是对象原始清单
    expect(headers).toEqual(['Name'])
    expect(rows).toEqual([['svc-1']])
  })

  // 回归：镜像 / 标签这类列的 accessor 是对象，导出要用列 meta 的 csvValue
  // 取扁平文本，否则单元格里会出现整个对象。
  it('exports the column meta csvValue instead of the raw accessor value', async () => {
    render(
      <ResourceTable<Row>
        resourceName="services"
        columns={[
          columnHelper.accessor('metadata.name', { header: 'Name' }),
          columnHelper.accessor(
            (row: Row) => ({ name: row.metadata.name, image: 'app:1.0' }),
            {
              id: 'images',
              header: 'Images',
              meta: { csvValue: (row: Row) => `image-of-${row.metadata.name}` },
            }
          ),
        ]}
        clusterScope={true}
        exportData={{ fileName: 'services' }}
      />
    )

    const user = userEvent.setup()
    await clickExport(user, 'downloadAll', 'csv')

    const [, headers, rows] = mockDownloadCsv.mock.calls[0]
    expect(headers).toEqual(['Name', 'Images'])
    expect(rows).toEqual([
      ['svc-1', 'image-of-svc-1'],
      ['svc-2', 'image-of-svc-2'],
      ['svc-3', 'image-of-svc-3'],
    ])
  })

  // 回归：workload 列表按命名空间分组，分组列在界面上是隐藏的（值由组标题
  // 展示）。导出要补上该列，并且落到实际资源行，而不是组标题行。
  it('includes the hidden grouping column and extra CSV columns', async () => {
    tableData.rows = [
      { metadata: { name: 'app-1', namespace: 'dev', uid: 'grp-1' } },
      { metadata: { name: 'app-2', namespace: 'prod', uid: 'grp-2' } },
    ]
    render(
      <ResourceTable<Row>
        resourceName="services"
        columns={[
          columnHelper.accessor('metadata.name', { header: 'Name' }),
          columnHelper.accessor((row: Row) => row.metadata.namespace ?? '', {
            id: 'namespace',
            header: 'Namespace',
          }),
        ]}
        clusterScope={true}
        grouping={{
          columnId: 'namespace',
          renderGroupHeader: (value) => value,
        }}
        exportData={{
          fileName: 'services',
          csvColumns: [
            {
              header: 'Binding',
              value: (row) => `binding-of-${row.metadata.namespace}`,
            },
          ],
        }}
      />
    )

    const user = userEvent.setup()
    await clickExport(user, 'downloadAll', 'csv')

    const [, headers, rows] = mockDownloadCsv.mock.calls[0]
    expect(headers).toEqual(['Namespace', 'Name', 'Binding'])
    expect(rows).toEqual([
      ['dev', 'app-1', 'binding-of-dev'],
      ['prod', 'app-2', 'binding-of-prod'],
    ])
  })
})

describe('ResourceTable column order', () => {
  const fixedOrderColumns = [
    columnHelper.accessor('metadata.name', { header: 'Name' }),
    columnHelper.accessor('metadata.uid', { header: 'UID' }),
  ]

  beforeEach(() => {
    localStorage.clear()
  })

  // 列只能手动调宽，不提供拖动表头换位：表头不带 draggable，
  // 列顺序始终是列定义里的顺序（旧版本存下的列序偏好也不再被读取）。
  it('renders columns in definition order and does not make headers draggable', () => {
    localStorage.setItem(
      '-services-columnOrder',
      JSON.stringify(['select', 'metadata_uid', 'metadata_name'])
    )
    render(
      <ResourceTable<Row>
        resourceName="services"
        columns={fixedOrderColumns}
        clusterScope={true}
      />
    )

    const headers = screen.getAllByRole('columnheader')
    headers.forEach((header) => {
      expect(header).not.toHaveAttribute('draggable')
    })
    const texts = headers.map((header) => header.textContent ?? '')
    expect(texts.indexOf('Name')).toBeLessThan(texts.indexOf('UID'))
  })
})
