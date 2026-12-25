"use client";
import { useRef, useState } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeading,
  Field,
  Input,
  Notice,
  Textarea,
} from "../../components/ui";
import { userFacingError } from "../../components/user-facing-error";
import { MAX_AGENT_MESSAGE_LENGTH } from "../board/agent/agent-api";
import { WorkspaceToolIcon } from "./WorkspaceToolIcon";
import styles from "./projects.module.css";
import motion from "./project-motion.module.css";
import { useProjectNameValidation } from "./project-name";
import { isProjectCreationRejected } from "./projects-api";

interface CreateProjectDialogProps {
  readonly onClose: () => void;
  readonly onCreate: (name: string, idempotencyKey: string, prompt?: string) => Promise<void>;
  readonly open: boolean;
}
export function CreateProjectDialog({
  onClose,
  onCreate,
  open,
}: CreateProjectDialogProps) {
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);
  const creation = useRef<{ name: string; key: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const validation = useProjectNameValidation(name, open);
  const close = () => {
    if (!pending.current) {
      onClose();
    }
  };
  const submit = async () => {
    if (pending.current) return;
    const value = name.trim();
    if (!validation.validate(input.current)) return;
    pending.current = true;
    setSubmitting(true);
    setError(null);
    try {
      if (creation.current?.name !== value) {
        creation.current = { name: value, key: crypto.randomUUID() };
      }
      await onCreate(value, creation.current.key, prompt.trim() ? prompt : undefined);
      pending.current = false;
      close();
    } catch (cause) {
      if (isProjectCreationRejected(cause)) creation.current = null;
      setError(userFacingError(cause, "创建项目失败，请稍后重试。"));
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Dialog
      open={open}
      onAfterClose={() => {
        creation.current = null;
        setName("");
        setPrompt("");
        setError(null);
        validation.reset();
      }}
      label="给新系列一个名字"
      onClose={close}
      className={styles.createDialog}
    >
      <form
        noValidate
        aria-busy={submitting}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <DialogHeading
          title="给新系列一个名字"
          icon={<WorkspaceToolIcon name="projects" size={23} />}
          onClose={close}
          busy={submitting}
        />
        <DialogBody>
          <div className={styles.createFields}>
            <div className={styles.nameHeading}>
              <label htmlFor="project-name">项目名称</label>
              <span id="project-name-length">
                {name.length >= 60 ? `${name.length} / 80` : "3–80 个字符"}
              </span>
            </div>
            <Input
              autoFocus
              ref={input}
              id="project-name"
              aria-invalid={Boolean(validation.error)}
              aria-describedby={validation.error ? "create-project-error" : "project-name-length"}
              required
              minLength={3}
              maxLength={80}
              onBlur={validation.onBlur}
              onCompositionStart={validation.onCompositionStart}
              onCompositionEnd={validation.onCompositionEnd}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
              placeholder="例：2027 春夏轮廓实验"
              readOnly={submitting}
              value={name}
            />
            {validation.error ? (
              <p className={motion.fieldFeedback} id="create-project-error" role="alert">
                <span>{validation.error}</span>
              </p>
            ) : null}
            <Field
              hint={prompt.length >= MAX_AGENT_MESSAGE_LENGTH - 400
                ? `还可输入 ${MAX_AGENT_MESSAGE_LENGTH - prompt.length} 个字符。`
                : "消息会带到设计助手，进入画布后可编辑并发送。"}
              label="第一条消息（可选）"
            >
              <Textarea
                maxLength={MAX_AGENT_MESSAGE_LENGTH}
                readOnly={submitting}
                onChange={(event) => { setPrompt(event.target.value); setError(null); }}
                placeholder="帮我想几个适合春季通勤的轻量外套方向。"
                rows={4}
                value={prompt}
              />
            </Field>
          </div>
          {error ? <Notice tone="error">{error}</Notice> : null}
        </DialogBody>
        <DialogFooter>
          <Button disabled={submitting} onClick={close}>
            取消
          </Button>
          <Button
            interaction="ripple"
            variant="primary"
            loading={submitting}
            type="submit"
          >
            {submitting ? "正在创建…" : "创建项目"}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
