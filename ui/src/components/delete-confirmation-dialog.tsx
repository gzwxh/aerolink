import { useState, type ReactNode } from 'react'
import { AlertTriangle, Copy } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { copyToClipboard } from '@/lib/clipboard'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { ConfirmFillInput } from '@/components/confirm-fill-input'

interface DeleteConfirmationDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  resourceName: string
  resourceType: string
  onConfirm: (force?: boolean, wait?: boolean) => void
  isDeleting?: boolean
  // 调用方判定「现在不能删」（例如资源还被别处引用）：确认按钮保持不可点，
  // 由 extraContent 说明原因与先做什么。
  confirmDisabled?: boolean
  namespace?: string
  additionalNote?: string
  showAdditionalOptions?: boolean
  // 额外的删除选项（例如集群删除时是否一并删除权限绑定）。
  extraContent?: ReactNode
  /**
   * 可供一键复制的排查信息（目前用于删除 Pod）：弹窗里额外展示 Node / IP 等行，
   * 并把完整文本复制出去。不传则不渲染。
   */
  copyInfo?: DeleteCopyInfo
}

export interface DeleteCopyInfo {
  /** 复制按钮文案。 */
  label: string
  /** 一键复制出去的完整文本。 */
  text: string
  /** 在「即将删除」信息块里额外展示的行（Node、Pod IP 等）。 */
  lines?: Array<{ label: string; value: string }>
}

export function DeleteConfirmationDialog({
  open,
  onOpenChange,
  resourceName,
  resourceType,
  onConfirm,
  isDeleting,
  confirmDisabled,
  namespace,
  additionalNote,
  showAdditionalOptions = false,
  extraContent,
  copyInfo,
}: DeleteConfirmationDialogProps) {
  const { t } = useTranslation()
  const [confirmationInput, setConfirmationInput] = useState('')
  const [forceDelete, setForceDelete] = useState(false)
  const [wait, setWait] = useState(true)

  const handleDialogChange = (open: boolean) => {
    if (!open) {
      setConfirmationInput('')
      setForceDelete(false)
    }
    onOpenChange(open)
  }

  const handleConfirm = () => {
    if (confirmationInput === resourceName) {
      onConfirm(forceDelete, wait)
    }
  }

  const handleCopy = async () => {
    if (!copyInfo) return
    if (await copyToClipboard(copyInfo.text)) {
      toast.success(t('deleteConfirmation.copied', '已复制'))
    } else {
      toast.error(
        t('common.messages.copyFailed', '复制失败，请手动选择文本后复制')
      )
    }
  }

  const isConfirmDisabled =
    confirmationInput !== resourceName || isDeleting || confirmDisabled

  return (
    <Dialog open={open} onOpenChange={handleDialogChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-destructive/10">
              <AlertTriangle className="h-5 w-5 text-destructive" />
            </div>
            <div className="flex-1">
              <DialogTitle className="text-left">
                {t('deleteConfirmation.title', { type: resourceType })}
              </DialogTitle>
              <DialogDescription className="text-left">
                {t('deleteConfirmation.description')}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4">
          {additionalNote && (
            <p className="mt-2 text-muted-foreground">{additionalNote}</p>
          )}
          {extraContent}
          <div className="rounded-lg bg-destructive/5 p-4 border border-destructive/20">
            <div className="text-sm">
              <p className="font-medium text-destructive mb-2">
                {t('deleteConfirmation.aboutToDelete')}
              </p>
              <div className="space-y-1 text-muted-foreground">
                <p>
                  <span className="font-medium">
                    {t('common.fields.name')}:
                  </span>{' '}
                  {resourceName}
                </p>
                <p>
                  <span className="font-medium">
                    {t('deleteConfirmation.type')}:
                  </span>{' '}
                  {resourceType}
                </p>
                {namespace && (
                  <p>
                    <span className="font-medium">
                      {t('common.fields.namespace')}:
                    </span>{' '}
                    {namespace}
                  </p>
                )}
                {copyInfo?.lines?.map((line) => (
                  <p key={line.label} className="break-all">
                    <span className="font-medium">{line.label}:</span>{' '}
                    {line.value}
                  </p>
                ))}
              </div>
              {copyInfo && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2 h-7 gap-1.5"
                  onClick={() => void handleCopy()}
                >
                  <Copy className="size-3.5" />
                  {copyInfo.label}
                </Button>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="confirmation">
              {t('deleteConfirmation.typeToConfirm')}{' '}
              <span className=" font-semibold">{resourceName}</span>{' '}
              {t('deleteConfirmation.toConfirm')}
            </Label>
            <ConfirmFillInput
              id="confirmation"
              value={confirmationInput}
              onChange={setConfirmationInput}
              fillValue={resourceName}
              fillLabel={t('deleteConfirmation.fillConfirmName', '一键输入')}
              placeholder={resourceName}
            />
          </div>
          {showAdditionalOptions && (
            <>
              <div className="flex items-center space-x-2">
                <Checkbox
                  id="wait"
                  checked={wait}
                  onCheckedChange={(checked) => setWait(checked === true)}
                />
                <label
                  htmlFor="wait"
                  className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                >
                  {t('deleteConfirmation.wait')}
                </label>
              </div>

              <div className="flex items-center space-x-2">
                <Checkbox
                  id="force-delete"
                  checked={forceDelete}
                  onCheckedChange={(checked) =>
                    setForceDelete(checked === true)
                  }
                />
                <label
                  htmlFor="force-delete"
                  className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                >
                  {t('deleteConfirmation.forceDelete')}
                </label>
              </div>
              <p className="text-xs text-muted-foreground ml-6 -mt-2">
                {t('deleteConfirmation.finalizerNote')}
              </p>
            </>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => handleDialogChange(false)}
            disabled={isDeleting}
          >
            {t('common.actions.cancel')}
          </Button>
          <Button
            variant="destructive"
            onClick={handleConfirm}
            disabled={isConfirmDisabled}
          >
            {isDeleting
              ? t('deleteConfirmation.deleting')
              : t('common.actions.delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
