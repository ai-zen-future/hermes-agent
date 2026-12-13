// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type * as PortalProjectsSync from '@/store/portal-projects-sync'

const createPortalProjectSynced = vi.fn()
const deletePortalProjectSynced = vi.fn()

vi.mock('@/store/portal-projects-sync', async importOriginal => ({
  ...(await importOriginal<typeof PortalProjectsSync>()),
  createPortalProjectSynced: (...args: unknown[]) => createPortalProjectSynced(...args),
  deletePortalProjectSynced: (...args: unknown[]) => deletePortalProjectSynced(...args)
}))
vi.mock('@/store/notifications', () => ({ notify: vi.fn(), notifyError: vi.fn() }))

import { setApiRequestConnection } from '@/api/client'
import { RemoteFolderPicker } from '@/app/right-sidebar/files/remote-picker'
import type { SessionInfo } from '@/hermes'
import { notify } from '@/store/notifications'
import {
  $portalAgentProjects,
  closePortalCreateProjectDialog,
  openPortalCreateProjectDialog,
  type PortalCreateProjectRequest,
  recordPortalBackendProjectSupport
} from '@/store/portal-projects'
import { $connection, $sessions } from '@/store/session'

import { PortalCreateProjectDialog } from './portal-create-project-dialog'

const owner = { connectionId: null, profile: 'default' }
const project = { backend: true, id: 'p_new', name: 'New' }

beforeEach(() => {
  window.localStorage.clear()
  $portalAgentProjects.set({})
  $sessions.set([])
  recordPortalBackendProjectSupport(owner, true)
  createPortalProjectSynced.mockReset()
  deletePortalProjectSynced.mockReset()
  vi.mocked(notify).mockClear()
})

afterEach(() => {
  closePortalCreateProjectDialog()
  cleanup()
  $connection.set(null)
  setApiRequestConnection(null)
  vi.unstubAllGlobals()
})

async function createAndUndo(request: Partial<PortalCreateProjectRequest> = {}): Promise<void> {
  render(<PortalCreateProjectDialog />)
  openPortalCreateProjectDialog({ agentLabel: 'default', owner, session: { id: 's-1', title: 'Chat' }, ...request })
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'New' } })
  fireEvent.submit(screen.getByRole('textbox').closest('form')!)
  await waitFor(() => expect(notify).toHaveBeenCalled())
  const toast = vi.mocked(notify).mock.calls.at(-1)?.[0] as { action: { onClick: () => void } }
  toast.action.onClick()
}

// The dialog never moved the chat when the assignment was refused (another device may have filed it
// since): Undo must not write the chat's old membership over that.
it('Undo only deletes the new project when the chat was not moved into it', async () => {
  createPortalProjectSynced.mockResolvedValue({ moveRefused: true, previousProjectId: undefined, project })

  await createAndUndo()

  expect(deletePortalProjectSynced).toHaveBeenCalledWith(owner, project, undefined)
})

it('Undo returns the chat when it was moved into the new project', async () => {
  createPortalProjectSynced.mockResolvedValue({ previousProjectId: undefined, project })

  await createAndUndo()

  expect(deletePortalProjectSynced).toHaveBeenCalledWith(owner, project, expect.objectContaining({ sessionId: 's-1' }))
})

// The chat header and tab menus have no owner route; their dialog must still find the chat's own
// (connection-tagged) row, or Undo would reset its membership instead of restoring it.
it('Undo restores the stored filing of a chat opened from a menu without an owner route', async () => {
  $sessions.set([
    { connection_id: 'remote-b', id: 's-1', profile: 'default', project_id: 'p_old', started_at: 1 } as SessionInfo
  ])
  createPortalProjectSynced.mockResolvedValue({ previousProjectId: undefined, project })

  await createAndUndo({ unrouted: true })

  expect(deletePortalProjectSynced).toHaveBeenCalledWith(
    owner,
    project,
    expect.objectContaining({ previousStoredProjectId: 'p_old', sessionId: 's-1' })
  )
})

it('attaches a folder from the project machine, including folders created inside the picker', async () => {
  const projectOwner = { connectionId: 'machine-b', profile: 'work' }
  const nativeSelectPaths = vi.fn()
  const api = vi.fn(({ body, connectionId, path }: { body?: { path: string }; connectionId: string; path: string }) => {
    const cwd = connectionId === projectOwner.connectionId ? '/srv/b' : '/srv/a'

    if (path === '/api/fs/default-cwd') {
      return Promise.resolve({ branch: 'main', cwd })
    }

    if (path === '/api/files/mkdir') {
      return Promise.resolve({ path: body?.path })
    }

    const folderPath = new URL(path, 'http://fixture.invalid').searchParams.get('path')

    return Promise.resolve({
      entries: folderPath === cwd ? [{ isDirectory: true, name: 'repo', path: `${cwd}/repo` }] : []
    })
  })

  vi.stubGlobal('hermesDesktop', { api, selectPaths: nativeSelectPaths })
  $connection.set({ connectionId: 'machine-a', mode: 'remote', profile: 'primary' } as never)
  setApiRequestConnection('machine-a')
  createPortalProjectSynced.mockResolvedValue({ project })

  render(
    <>
      <PortalCreateProjectDialog />
      <RemoteFolderPicker />
    </>
  )
  openPortalCreateProjectDialog({ agentLabel: 'work', owner: projectOwner })
  fireEvent.click(await screen.findByRole('button', { name: 'Attach folder…' }))

  await screen.findByText('repo')
  expect(api).toHaveBeenCalledWith({ ...projectOwner, path: '/api/fs/default-cwd' })
  expect(api).toHaveBeenCalledWith({ ...projectOwner, path: '/api/fs/list?path=%2Fsrv%2Fb' })

  fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
  const folderName = screen.getByRole('textbox', { name: 'Folder name' })
  fireEvent.change(folderName, { target: { value: 'new-project' } })
  fireEvent.keyDown(folderName, { key: 'Enter' })
  await waitFor(() => expect(api).toHaveBeenCalledWith({
    ...projectOwner,
    body: { path: '/srv/b/new-project' },
    method: 'POST',
    path: '/api/files/mkdir'
  }))
  await waitFor(() => expect(api).toHaveBeenCalledWith({
    ...projectOwner,
    path: '/api/fs/list?path=%2Fsrv%2Fb%2Fnew-project'
  }))
  fireEvent.click(screen.getByRole('button', { name: 'Select folder' }))

  const name = await screen.findByRole('textbox')
  fireEvent.change(name, { target: { value: 'New' } })
  fireEvent.submit(name.closest('form')!)
  await waitFor(() => expect(createPortalProjectSynced).toHaveBeenCalledWith(
    projectOwner,
    'New',
    expect.objectContaining({ folder: '/srv/b/new-project' })
  ))
  expect(nativeSelectPaths).not.toHaveBeenCalled()
  expect(api.mock.calls.every(([request]) => request.connectionId === projectOwner.connectionId)).toBe(true)
})
