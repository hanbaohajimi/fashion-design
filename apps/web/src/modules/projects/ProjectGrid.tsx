import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { ProjectCard } from "./ProjectCard";
import type { Project } from "./project-types";
import styles from "./projects.module.css";
import { useProjectGridMotion } from "./use-project-grid-motion";

interface ProjectActions {
  readonly onArchive: (project: Project) => Promise<void>;
  readonly onDelete: (project: Project) => Promise<void>;
  readonly onDuplicate: (project: Project) => Promise<void>;
  readonly onRename: (project: Project, name: string) => Promise<void>;
  readonly onRestore: (project: Project) => Promise<void>;
}

interface ProjectGridProps extends ProjectActions {
  readonly duplicatingProjectIds: ReadonlySet<string>;
  readonly projects: readonly Project[];
  readonly resultKey: string | null;
  readonly highlight?: string;
  readonly busy?: boolean;
}

const GridCard = memo(ProjectCard);

// Search drafts update the URL on every keystroke. Keep the previous cards
// mounted and skip rebuilding their menus until the result actually changes.
function useProjectActions(actions: ProjectActions) {
  const current = useRef(actions);
  useLayoutEffect(() => { current.current = actions; });
  return useMemo<ProjectActions>(() => ({
    onArchive: (project) => current.current.onArchive(project),
    onDelete: (project) => current.current.onDelete(project),
    onDuplicate: (project) => current.current.onDuplicate(project),
    onRename: (project, name) => current.current.onRename(project, name),
    onRestore: (project) => current.current.onRestore(project),
  }), []);
}

export function ProjectGrid({
  duplicatingProjectIds,
  projects,
  resultKey,
  highlight = "",
  busy,
  ...actions
}: ProjectGridProps) {
  const root = useProjectGridMotion(projects, resultKey);
  const commands = useProjectActions(actions);
  return (
    <section ref={root} aria-label="项目列表" aria-busy={busy || undefined} className={styles.projectGrid}>
      {projects.map((project, index) => (
        <GridCard
          {...commands}
          duplicating={duplicatingProjectIds.has(project.id)}
          index={index}
          key={project.id}
          highlight={highlight}
          project={project}
        />
      ))}
    </section>
  );
}
