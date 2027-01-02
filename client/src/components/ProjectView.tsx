import { useState, type FormEvent } from 'react'
import { MASKED_HEADER_VALUE } from '../lib/monitoring.ts'
import type { Endpoint, Project, RequestFn } from '../types.ts'
import { Modal } from './Modal.tsx'
import { Empty, EndpointTable, PanelHead } from './Tables.tsx'

type HeaderRow = {
  id: string
  name: string
  value: string
  preserved: boolean
}

type ProjectViewProps = {
  projects: Project[]
  endpoints: Endpoint[]
  request: RequestFn
  refresh: () => Promise<void>
  busy: boolean
  setBusy: (value: boolean) => void
  setError: (value: string) => void
  onRunChecks: (projectId: string) => Promise<void>
  runningProject: string
}

function createHeaderRows(endpoint: Endpoint | null): HeaderRow[] {
  const names = endpoint?.headerNames ?? Object.keys(endpoint?.headers ?? {})
  return names.map((name, index) => ({
    id: `existing-${index}-${name}`,
    name,
    value: MASKED_HEADER_VALUE,
    preserved: true,
  }))
}

export function ProjectView({
  projects,
  endpoints,
  request,
  refresh,
  busy,
  setBusy,
  setError,
  onRunChecks,
  runningProject,
}: ProjectViewProps) {
  const [selectedProject, setSelectedProject] = useState('')
  const [creatingProject, setCreatingProject] = useState(false)
  const [projectToEdit, setProjectToEdit] = useState<Project | null>(null)
  const [endpointToEdit, setEndpointToEdit] = useState<Endpoint | null>(null)
  const [addingEndpoint, setAddingEndpoint] = useState(false)
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>([])
  const [headersTouched, setHeadersTouched] = useState(false)
  const [modalError, setModalError] = useState('')

  function openCreateProject() {
    setError('')
    setModalError('')
    setProjectToEdit(null)
    setCreatingProject(true)
  }

  function openEditProject(project: Project) {
    setError('')
    setModalError('')
    setCreatingProject(false)
    setProjectToEdit(project)
  }

  function closeProjectModal() {
    setCreatingProject(false)
    setProjectToEdit(null)
    setModalError('')
  }

  function openAddEndpoint(projectId: string) {
    setError('')
    setModalError('')
    setSelectedProject(projectId)
    setEndpointToEdit(null)
    setHeaderRows([])
    setHeadersTouched(false)
    setAddingEndpoint(true)
  }

  function openEditEndpoint(endpoint: Endpoint) {
    setError('')
    setModalError('')
    setAddingEndpoint(false)
    setEndpointToEdit(endpoint)
    setHeaderRows(createHeaderRows(endpoint))
    setHeadersTouched(false)
  }

  function closeEndpointModal() {
    setAddingEndpoint(false)
    setEndpointToEdit(null)
    setHeaderRows([])
    setHeadersTouched(false)
    setModalError('')
  }

  function addHeaderRow() {
    setHeadersTouched(true)
    setHeaderRows((rows) => [
      ...rows,
      { id: `new-${Date.now()}-${rows.length}`, name: '', value: '', preserved: false },
    ])
  }

  function updateHeaderRow(id: string, patch: Partial<HeaderRow>) {
    setHeadersTouched(true)
    setHeaderRows((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)))
  }

  function replaceHeaderRow(id: string) {
    setHeadersTouched(true)
    setHeaderRows((rows) =>
      rows.map((row) => (row.id === id ? { ...row, value: '', preserved: false } : row)),
    )
  }

  function removeHeaderRow(id: string) {
    setHeadersTouched(true)
    setHeaderRows((rows) => rows.filter((row) => row.id !== id))
  }

  async function saveProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setModalError('')
    const form = new FormData(event.currentTarget)
    const body = {
      name: form.get('name'),
      baseUrl: form.get('baseUrl'),
      description: form.get('description'),
      expectedStatus: Number(form.get('expectedStatus')),
      active: form.get('active') === 'true',
    }
    try {
      await request(projectToEdit ? `/projects/${projectToEdit._id}` : '/projects', {
        method: projectToEdit ? 'PATCH' : 'POST',
        body: JSON.stringify(body),
      })
      closeProjectModal()
      await refresh()
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : 'Could not save project')
    } finally {
      setBusy(false)
    }
  }

  async function deleteProject(project: Project) {
    if (!window.confirm(`Delete ${project.name} and its monitoring history?`)) return
    setBusy(true)
    setError('')
    try {
      await request(`/projects/${project._id}`, { method: 'DELETE' })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete project')
    } finally {
      setBusy(false)
    }
  }

  async function saveEndpoint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setModalError('')
    const form = new FormData(event.currentTarget)
    const body: Record<string, unknown> = {
      path: form.get('path'),
      method: form.get('method'),
    }

    if (headersTouched || (!endpointToEdit && headerRows.length > 0)) {
      const headersPayload: Record<string, string> = {}
      for (const row of headerRows) {
        const name = row.name.trim()
        if (!name && !row.value) continue
        if (!name) {
          setModalError('Every custom header must have a name.')
          setBusy(false)
          return
        }
        if (!row.preserved && !row.value) {
          setModalError(`Enter a value for header "${name}" or remove it.`)
          setBusy(false)
          return
        }
        if (Object.prototype.hasOwnProperty.call(headersPayload, name)) {
          setModalError(`Duplicate header name: "${name}".`)
          setBusy(false)
          return
        }
        headersPayload[name] = row.preserved ? MASKED_HEADER_VALUE : row.value
      }
      body.headers = headersPayload
    }

    const path = endpointToEdit
      ? `/projects/endpoints/${endpointToEdit._id}`
      : `/projects/${selectedProject}/endpoints`
    try {
      await request(path, {
        method: endpointToEdit ? 'PATCH' : 'POST',
        body: JSON.stringify(body),
      })
      closeEndpointModal()
      await refresh()
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : 'Could not save endpoint')
    } finally {
      setBusy(false)
    }
  }

  async function deleteEndpoint(endpoint: Endpoint) {
    if (!window.confirm(`Delete ${endpoint.method} ${endpoint.path} and its monitoring history?`)) {
      return
    }
    setBusy(true)
    setError('')
    try {
      await request(`/projects/endpoints/${endpoint._id}`, { method: 'DELETE' })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete endpoint')
    } finally {
      setBusy(false)
    }
  }

  const showProjectModal = creatingProject || Boolean(projectToEdit)

  return (
    <>
      <section className="panel">
        <PanelHead
          title="Your projects"
          subtitle="Group API endpoints by service or environment"
          action={
            <button type="button" className="primary small-button" onClick={openCreateProject}>
              ＋ New project
            </button>
          }
        />
        {!projects.length ? (
          <Empty
            title="No projects yet"
            description="Create a project to start monitoring an API."
            action={
              <button type="button" className="primary" onClick={openCreateProject}>
                Create project
              </button>
            }
          />
        ) : (
          <div className="project-grid">
            {projects.map((project) => {
              const projectEndpoints = endpoints.filter((endpoint) => endpoint.project === project._id)
              const runDisabled =
                !project.active || !projectEndpoints.length || runningProject === project._id
              const runTitle = !project.active
                ? 'Resume this project to run checks'
                : !projectEndpoints.length
                  ? 'Add an endpoint to run checks'
                  : undefined

              return (
                <article className="project-card" key={project._id}>
                  <div className="project-card-top">
                    <span className="project-symbol">◫</span>
                    <span className={`project-state ${project.active ? 'enabled' : ''}`}>
                      {project.active ? 'Active' : 'Paused'}
                    </span>
                  </div>
                  <h3>{project.name}</h3>
                  <p className="project-url">{project.baseUrl}</p>
                  {project.description && <p className="project-description">{project.description}</p>}
                  <div className="project-card-meta">
                    <span>
                      {projectEndpoints.length} endpoint{projectEndpoints.length === 1 ? '' : 's'}
                    </span>
                    <span>Expected HTTP {project.expectedStatus}</span>
                  </div>
                  <div className="project-actions">
                    <button
                      type="button"
                      className="outline"
                      onClick={() => openAddEndpoint(project._id)}
                    >
                      ＋ Add endpoint
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={runDisabled}
                      title={runTitle}
                      onClick={() => void onRunChecks(project._id)}
                    >
                      {runningProject === project._id
                        ? 'Checking…'
                        : !project.active
                          ? 'Paused'
                          : 'Run checks'}
                    </button>
                  </div>
                  <div className="project-actions project-actions-secondary">
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => openEditProject(project)}
                    >
                      Edit project
                    </button>
                    <button
                      type="button"
                      className="link-button danger-link"
                      onClick={() => void deleteProject(project)}
                    >
                      Delete project
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      <section className="panel lower-panel">
        <PanelHead title="Endpoints by project" subtitle="Configured paths and current health" />
        {endpoints.length ? (
          <EndpointTable
            endpoints={endpoints}
            onEdit={openEditEndpoint}
            onDelete={(endpoint) => void deleteEndpoint(endpoint)}
          />
        ) : (
          <div className="empty compact">
            <p>Add an endpoint to a project to see it here.</p>
          </div>
        )}
      </section>

      {showProjectModal && (
        <Modal
          title={projectToEdit ? 'Edit project' : 'Create a project'}
          eyebrow="PROJECT SETTINGS"
          onClose={closeProjectModal}
        >
          <p className="muted modal-copy">
            {projectToEdit
              ? 'Update project details and its monitored base URL.'
              : 'A GET check for / will be created automatically.'}
          </p>
          <form className="stack" onSubmit={saveProject}>
            <label>
              Project name
              <input
                name="name"
                defaultValue={projectToEdit?.name ?? ''}
                placeholder="Production API"
                required
                maxLength={100}
              />
            </label>
            <label>
              Base URL
              <input
                name="baseUrl"
                type="url"
                defaultValue={projectToEdit?.baseUrl ?? ''}
                placeholder="https://api.example.com"
                required
              />
            </label>
            <label>
              Description <span className="optional">(optional)</span>
              <input
                name="description"
                defaultValue={projectToEdit?.description ?? ''}
                placeholder="What does this service do?"
                maxLength={500}
              />
            </label>
            <label>
              Expected HTTP status
              <input
                name="expectedStatus"
                type="number"
                defaultValue={projectToEdit?.expectedStatus ?? 200}
                min={100}
                max={599}
                required
              />
            </label>
            <label>
              Monitoring status
              <select name="active" defaultValue={String(projectToEdit?.active ?? true)}>
                <option value="true">Active</option>
                <option value="false">Paused</option>
              </select>
            </label>
            {modalError && (
              <p className="error modal-error" role="alert">
                {modalError}
              </p>
            )}
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Saving…' : projectToEdit ? 'Save project' : 'Create project'}
            </button>
          </form>
        </Modal>
      )}

      {(addingEndpoint || endpointToEdit) && (
        <Modal
          title={endpointToEdit ? 'Edit endpoint' : 'Add an endpoint'}
          eyebrow="ENDPOINT SETTINGS"
          onClose={closeEndpointModal}
        >
          <p className="muted modal-copy">Configure a relative path to check every 30 seconds.</p>
          <form className="stack" onSubmit={saveEndpoint}>
            <label>
              Path
              <input
                name="path"
                placeholder="/health"
                defaultValue={endpointToEdit?.path ?? '/health'}
                required
                maxLength={500}
              />
            </label>
            <label>
              HTTP method
              <select name="method" defaultValue={endpointToEdit?.method ?? 'GET'}>
                <option>GET</option>
                <option>POST</option>
                <option>PUT</option>
                <option>DELETE</option>
              </select>
            </label>

            <div className="headers-editor">
              <div className="headers-editor-head">
                <span>
                  Custom headers <span className="optional">(encrypted at rest)</span>
                </span>
                <button type="button" className="link-button" onClick={addHeaderRow}>
                  ＋ Add header
                </button>
              </div>
              <p className="headers-hint">
                Saved values are encrypted and never shown again after saving.
              </p>
              {headerRows.map((row) => (
                <div className="header-row" key={row.id}>
                  <input
                    aria-label="Header name"
                    placeholder="Authorization"
                    value={row.name}
                    readOnly={row.preserved}
                    onChange={(event) => updateHeaderRow(row.id, { name: event.target.value })}
                  />
                  <input
                    aria-label="Header value"
                    type={row.preserved ? 'text' : 'password'}
                    autoComplete="off"
                    placeholder={row.preserved ? MASKED_HEADER_VALUE : 'Secret value'}
                    value={row.value}
                    readOnly={row.preserved}
                    onChange={(event) => updateHeaderRow(row.id, { value: event.target.value })}
                  />
                  {row.preserved ? (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => replaceHeaderRow(row.id)}
                    >
                      Replace
                    </button>
                  ) : (
                    <span className="header-row-spacer" />
                  )}
                  <button
                    type="button"
                    className="link-button danger-link"
                    aria-label={`Remove header ${row.name || 'row'}`}
                    onClick={() => removeHeaderRow(row.id)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>

            {modalError && (
              <p className="error modal-error" role="alert">
                {modalError}
              </p>
            )}
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Saving…' : endpointToEdit ? 'Save endpoint' : 'Add endpoint'}
            </button>
          </form>
        </Modal>
      )}
    </>
  )
}
