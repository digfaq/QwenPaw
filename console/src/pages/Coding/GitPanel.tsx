/**
 * GitPanel – Source Control panel for Coding Mode.
 *
 * Features:
 *   • Current branch + branch switcher (dropdown)
 *   • Changed-files list with stage/unstage checkboxes
 *   • Per-file diff viewer (unified diff text)
 *   • Commit message input + Commit button
 *   • Recent commits log
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  Input,
  message,
  Modal,
  Popconfirm,
  Select,
  Tabs,
  Tag,
  Tooltip,
} from "antd";
import {
  GitBranch,
  GitCommit,
  GitMerge,
  RefreshCw,
  Plus,
  Minus,
  FileDiff,
  RotateCcw,
  Undo2,
  Sparkles,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { gitApi } from "../../api/modules/git";
import type {
  GitStatus,
  BranchInfo,
  CommitInfo,
  GitChangedFile,
} from "../../api/modules/git";
import styles from "./GitPanel.module.less";

const STATUS_LABELS: Record<string, { label: string; className: string }> = {
  M: { label: "M", className: styles.statusModified },
  A: { label: "A", className: styles.statusAdded },
  D: { label: "D", className: styles.statusDeleted },
  R: { label: "R", className: styles.statusRenamed },
  "?": { label: "U", className: styles.statusUntracked },
};

function StatusBadge({ status }: { status: string }) {
  const info = STATUS_LABELS[status] ?? {
    label: status,
    className: styles.statusUntracked,
  };
  return (
    <span className={`${styles.statusBadge} ${info.className}`}>
      {info.label}
    </span>
  );
}

// ---------------------------------------------------------------------------

export default function GitPanel({ chatId }: { chatId?: string }) {
  const { t, i18n } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [log, setLog] = useState<CommitInfo[]>([]);
  const [commitMsg, setCommitMsg] = useState("");
  const [committing, setCommitting] = useState(false);
  const [diffFile, setDiffFile] = useState<{
    path: string;
    staged: boolean;
    diff: string;
    title?: string;
  } | null>(null);
  const [generatingMsg, setGeneratingMsg] = useState(false);
  const [newBranchModal, setNewBranchModal] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [msgApi, contextHolder] = message.useMessage();
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Show full list when > FILE_LIMIT items */
  const [showAllUnstaged, setShowAllUnstaged] = useState(false);
  const [showAllStaged, setShowAllStaged] = useState(false);
  const FILE_LIMIT = 50;

  const refresh = useCallback(async () => {
    try {
      const [s, b] = await Promise.all([
        gitApi.status(chatId),
        gitApi.branches(chatId),
      ]);
      setStatus(s);
      setBranches(b);
    } catch {
      // Not a git repo or git not available – silently hide
      setStatus(null);
    }
  }, [chatId]);

  const refreshLog = useCallback(async () => {
    try {
      setLog(await gitApi.log(50, chatId));
    } catch {
      setLog([]);
    }
  }, [chatId]);

  // Re-fetch when the active chat changes because it may override project_dir.
  useEffect(() => {
    setStatus(null);
    setLog([]);
    void refresh();
    void refreshLog();
  }, [chatId, refresh, refreshLog]);

  useEffect(() => {
    // Poll every 10 s — reduced from 5 s to cut API load
    pollingRef.current = setInterval(() => void refresh(), 10000);
    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, [refresh]);

  // ---- Branch actions -------------------------------------------------------

  const handleCheckout = useCallback(
    async (branch: string) => {
      try {
        await gitApi.checkout(branch, false, chatId);
        await refresh();
        void msgApi.success(t("files.git.switchedTo", { branch }));
      } catch (e: unknown) {
        void msgApi.error(String(e));
      }
    },
    [chatId, refresh, msgApi, t],
  );

  const handleCreateBranch = useCallback(async () => {
    if (!newBranchName.trim()) return;
    try {
      await gitApi.checkout(newBranchName.trim(), true, chatId);
      setNewBranchModal(false);
      setNewBranchName("");
      await refresh();
      void msgApi.success(
        t("files.git.createdAndSwitched", { branch: newBranchName.trim() }),
      );
    } catch (e: unknown) {
      void msgApi.error(String(e));
    }
  }, [chatId, newBranchName, refresh, msgApi, t]);

  // ---- Stage / unstage ------------------------------------------------------

  const handleStage = useCallback(
    async (file: GitChangedFile) => {
      await gitApi.stage([file.path], chatId);
      await refresh();
    },
    [chatId, refresh],
  );

  const handleUnstage = useCallback(
    async (file: GitChangedFile) => {
      await gitApi.unstage([file.path], chatId);
      await refresh();
    },
    [chatId, refresh],
  );

  const handleStageAll = useCallback(async () => {
    await gitApi.stage([], chatId);
    await refresh();
  }, [chatId, refresh]);

  // ---- Discard --------------------------------------------------------------

  const handleDiscard = useCallback(
    async (file: GitChangedFile) => {
      try {
        await gitApi.discard([file.path], chatId);
        await refresh();
        void msgApi.success(t("files.git.discarded", { path: file.path }));
      } catch (e: unknown) {
        void msgApi.error(String(e));
      }
    },
    [chatId, refresh, msgApi, t],
  );

  // ---- Diff -----------------------------------------------------------------

  const handleShowDiff = useCallback(
    async (file: GitChangedFile) => {
      try {
        const isUntracked = file.status === "?";
        const res = await gitApi.diff(
          file.path,
          file.staged,
          isUntracked,
          chatId,
        );
        setDiffFile({
          path: file.path,
          staged: file.staged,
          diff: res.diff,
          title: `${file.path}${file.staged ? t("files.git.diffStaged") : ""}`,
        });
      } catch {
        // ignore
      }
    },
    [chatId],
  );

  const handleShowCommitDiff = useCallback(
    async (commit: CommitInfo) => {
      try {
        const res = await gitApi.commitDiff(commit.hash, chatId);
        setDiffFile({
          path: commit.hash,
          staged: false,
          diff: res.diff,
          title: `${commit.hash} · ${commit.message}`,
        });
      } catch {
        // ignore
      }
    },
    [chatId],
  );

  // ---- Revert ---------------------------------------------------------------

  const handleRevert = useCallback(
    async (commit: CommitInfo) => {
      try {
        await gitApi.revert(commit.hash, chatId);
        await refresh();
        await refreshLog();
        void msgApi.success(t("files.git.reverted", { hash: commit.hash }));
      } catch (e: unknown) {
        void msgApi.error(String(e));
      }
    },
    [chatId, refresh, refreshLog, msgApi, t],
  );

  // ---- Commit ---------------------------------------------------------------

  const handleCommit = useCallback(async () => {
    if (!commitMsg.trim()) {
      void msgApi.warning(t("files.git.pleaseEnterCommitMsg"));
      return;
    }
    const hasStaged = status?.changes.some((f) => f.staged);
    if (!hasStaged) {
      void msgApi.warning(t("files.git.noStagedFiles"));
      return;
    }
    setCommitting(true);
    try {
      await gitApi.commit(commitMsg.trim(), chatId);
      setCommitMsg("");
      await refresh();
      await refreshLog();
      void msgApi.success(t("files.git.committedSuccess"));
    } catch (e: unknown) {
      const raw = e instanceof Error ? e.message : String(e);
      if (raw.includes("nothing to commit")) {
        void msgApi.warning(t("files.git.nothingToCommit"));
      } else if (raw.includes("nothing added to commit")) {
        void msgApi.warning(t("files.git.noStagedFiles"));
      } else {
        void msgApi.error(raw);
      }
    } finally {
      setCommitting(false);
    }
  }, [chatId, commitMsg, status, refresh, refreshLog, msgApi, t]);

  // ---- AI commit message ----------------------------------------------------

  const handleGenerateMessage = useCallback(async () => {
    if (generatingMsg) return;
    const hasStaged = status?.changes.some((f) => f.staged);
    if (!hasStaged) {
      void msgApi.warning(t("files.git.genNeedsStaged"));
      return;
    }
    setGeneratingMsg(true);
    try {
      const language = (i18n.language || "en").split("-")[0] || "en";
      const res = await gitApi.generateMessage(language, chatId);
      if (res.source === "none" || !res.message) {
        void msgApi.warning(res.reason ?? t("files.git.genFailed"));
        return;
      }
      setCommitMsg(res.message);
      if (res.source === "fallback") {
        void msgApi.info(t("files.git.genFallback"));
      }
    } catch (e: unknown) {
      const raw = e instanceof Error ? e.message : String(e);
      void msgApi.error(raw || t("files.git.genFailed"));
    } finally {
      setGeneratingMsg(false);
    }
  }, [chatId, generatingMsg, status, msgApi, t, i18n.language]);

  // ---- Render ---------------------------------------------------------------

  if (status === null) return null; // not a git repo

  const staged = status.changes.filter((f) => f.staged);
  const unstaged = status.changes.filter((f) => !f.staged);
  const localBranches = branches.filter((b) => !b.remote);

  const visibleStaged = showAllStaged ? staged : staged.slice(0, FILE_LIMIT);
  const visibleUnstaged = showAllUnstaged
    ? unstaged
    : unstaged.slice(0, FILE_LIMIT);

  return (
    <div className={styles.panel}>
      {contextHolder}

      {/* Branch bar */}
      <div className={styles.branchBar}>
        <GitBranch size={13} className={styles.branchIcon} />
        <Select
          size="small"
          className={styles.branchSelect}
          value={status.branch}
          onChange={handleCheckout}
          options={localBranches.map((b) => ({
            value: b.name,
            label: b.name,
          }))}
          popupRender={(menu) => (
            <>
              {menu}
              <div
                className={styles.newBranchOption}
                onClick={() => setNewBranchModal(true)}
              >
                <Plus size={12} /> {t("files.git.newBranch")}
              </div>
            </>
          )}
        />
        {status.ahead > 0 && (
          <Tag color="blue" className={styles.syncTag}>
            ↑{status.ahead}
          </Tag>
        )}
        {status.behind > 0 && (
          <Tag color="orange" className={styles.syncTag}>
            ↓{status.behind}
          </Tag>
        )}
        <Tooltip title={t("files.git.refresh")}>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={() => {
              setLoading(true);
              void refresh().finally(() => setLoading(false));
            }}
          >
            <RefreshCw size={12} className={loading ? styles.spinning : ""} />
          </button>
        </Tooltip>
      </div>

      <Tabs
        size="small"
        className={styles.tabs}
        items={[
          {
            key: "changes",
            label: (
              <span>
                {t("files.git.changes")}{" "}
                {status.changes.length > 0 && (
                  <span className={styles.badge}>{status.changes.length}</span>
                )}
              </span>
            ),
            children: (
              <div className={styles.changesPane}>
                {/* Staged */}
                {staged.length > 0 && (
                  <div className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <span>{t("files.git.stagedCount", { count: staged.length })}</span>
                      <Tooltip title={t("files.git.unstageAll")}>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          onClick={() =>
                            void gitApi.unstage([], chatId).then(refresh)
                          }
                        >
                          <Minus size={11} />
                        </button>
                      </Tooltip>
                    </div>
                    {visibleStaged.map((f) => (
                      <FileRow
                        key={f.path + "-staged"}
                        file={f}
                        onStage={() => void handleUnstage(f)}
                        onDiff={() => void handleShowDiff(f)}
                        actionIcon={<Minus size={11} />}
                        actionTip={t("files.git.unstage")}
                      />
                    ))}
                    {!showAllStaged && staged.length > FILE_LIMIT && (
                      <button
                        type="button"
                        className={styles.showMoreBtn}
                        onClick={() => setShowAllStaged(true)}
                      >
                        {t("files.git.showAll", { count: staged.length })}
                      </button>
                    )}
                  </div>
                )}

                {/* Unstaged */}
                {unstaged.length > 0 && (
                  <div className={styles.section}>
                    <div className={styles.sectionHeader}>
                      <span>{t("files.git.changesCount", { count: unstaged.length })}</span>
                      <Tooltip title={t("files.git.stageAll")}>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          onClick={() => void handleStageAll()}
                        >
                          <Plus size={11} />
                        </button>
                      </Tooltip>
                    </div>
                    {visibleUnstaged.map((f) => (
                      <FileRow
                        key={f.path + "-unstaged"}
                        file={f}
                        onStage={() => void handleStage(f)}
                        onDiff={() => void handleShowDiff(f)}
                        onDiscard={() => void handleDiscard(f)}
                        actionIcon={<Plus size={11} />}
                        actionTip={t("files.git.stage")}
                      />
                    ))}
                    {!showAllUnstaged && unstaged.length > FILE_LIMIT && (
                      <button
                        type="button"
                        className={styles.showMoreBtn}
                        onClick={() => setShowAllUnstaged(true)}
                      >
                        {t("files.git.showAll", { count: unstaged.length })}
                      </button>
                    )}
                  </div>
                )}

                {status.changes.length === 0 && (
                  <p className={styles.empty}>{t("files.git.noChanges")}</p>
                )}
              </div>
            ),
          },
          {
            key: "log",
            label: t("files.git.history"),
            children: (
              <div className={styles.logPane}>
                {log.length === 0 ? (
                  <p className={styles.empty}>{t("files.git.noCommits")}</p>
                ) : (
                  log.map((c) => (
                    <div key={c.hash} className={styles.logEntry}>
                      <div className={styles.logEntryTop}>
                        <span className={styles.logHash}>{c.hash}</span>
                        <span className={styles.logMsg}>{c.message}</span>
                        <div className={styles.logActions}>
                          <Tooltip title={t("files.git.viewDiff")}>
                            <button
                              type="button"
                              className={styles.iconBtn}
                              onClick={() => void handleShowCommitDiff(c)}
                            >
                              <FileDiff size={11} />
                            </button>
                          </Tooltip>
                          <Popconfirm
                            title={t("files.git.revertConfirmTitle", { message: c.message })}
                            description={t("files.git.revertConfirmDesc")}
                            onConfirm={() => void handleRevert(c)}
                            okText={t("files.git.discard")}
                            cancelText={t("files.git.cancel")}
                            placement="topRight"
                          >
                            <Tooltip title={t("files.git.revertThisCommit")}>
                              <button type="button" className={styles.iconBtn}>
                                <Undo2 size={11} />
                              </button>
                            </Tooltip>
                          </Popconfirm>
                        </div>
                      </div>
                      <span className={styles.logMeta}>
                        {c.author} · {c.date}
                      </span>
                    </div>
                  ))
                )}
              </div>
            ),
          },
        ]}
      />

      {/* Commit box — outside Tabs so it's always pinned at bottom */}
      <div className={styles.commitBox}>
        <Input.TextArea
          rows={2}
          placeholder={t("files.git.commitMessage")}
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          className={styles.commitInput}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              void handleCommit();
            }
          }}
        />
        <div className={styles.commitActions}>
          <Tooltip title={t("files.git.generateMessageHint")}>
            <Button
              size="small"
              className={styles.generateBtn}
              icon={<Sparkles size={12} />}
              loading={generatingMsg}
              onClick={() => void handleGenerateMessage()}
            >
              {commitMsg.trim()
                ? t("files.git.regenerateMessage")
                : t("files.git.generateMessage")}
            </Button>
          </Tooltip>
          <Button
            type="primary"
            size="small"
            className={styles.commitBtn}
            loading={committing}
            onClick={handleCommit}
            icon={<GitCommit size={12} />}
          >
            {t("files.git.commit")}
          </Button>
        </div>
      </div>

      {/* Diff modal */}
      <Modal
        open={!!diffFile}
        title={
          <span>
            <FileDiff size={14} style={{ marginRight: 6 }} />
            {diffFile?.title ?? diffFile?.path}
          </span>
        }
        onCancel={() => setDiffFile(null)}
        footer={null}
        width="80vw"
        styles={{ body: { padding: 0 } }}
      >
        {diffFile && <UnifiedDiffView diff={diffFile.diff} />}
      </Modal>

      {/* New branch modal */}
      <Modal
        open={newBranchModal}
        title={
          <span>
            <GitMerge size={14} style={{ marginRight: 6 }} />
            {t("files.git.newBranch")}
          </span>
        }
        onOk={handleCreateBranch}
        onCancel={() => {
          setNewBranchModal(false);
          setNewBranchName("");
        }}
        okText={t("files.git.createAndSwitch")}
        cancelText={t("files.git.cancel")}
        width={360}
      >
        <Input
          placeholder={t("files.git.branchNamePlaceholder")}
          value={newBranchName}
          onChange={(e) => setNewBranchName(e.target.value)}
          onPressEnter={handleCreateBranch}
          autoFocus
        />
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------------------
// File row
// ---------------------------------------------------------------------------

interface FileRowProps {
  file: GitChangedFile;
  onStage: () => void;
  onDiff: () => void;
  onDiscard?: () => void;
  actionIcon: React.ReactNode;
  actionTip: string;
}

function FileRow({
  file,
  onStage,
  onDiff,
  onDiscard,
  actionIcon,
  actionTip,
}: FileRowProps) {
  const { t } = useTranslation();
  const name = file.path.split("/").pop() ?? file.path;
  return (
    <div className={styles.fileRow}>
      <StatusBadge status={file.status} />
      <Tooltip title={file.path}>
        <span className={styles.fileName}>{name}</span>
      </Tooltip>
      <div className={styles.fileActions}>
        <Tooltip title={t("files.git.viewDiff")}>
          <button type="button" className={styles.iconBtn} onClick={onDiff}>
            <FileDiff size={11} />
          </button>
        </Tooltip>
        {onDiscard && (
          <Popconfirm
            title={t("files.git.discardConfirmTitle")}
            description={t("files.git.discardConfirmDesc", { path: file.path })}
            onConfirm={onDiscard}
            okText={t("files.git.discard")}
            cancelText={t("files.git.cancel")}
            okButtonProps={{ danger: true }}
            placement="topRight"
          >
            <Tooltip title={t("files.git.discard")}>
              <button type="button" className={styles.iconBtn}>
                <RotateCcw size={11} />
              </button>
            </Tooltip>
          </Popconfirm>
        )}
        <Tooltip title={actionTip}>
          <button type="button" className={styles.iconBtn} onClick={onStage}>
            {actionIcon}
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Unified diff viewer
// ---------------------------------------------------------------------------

function UnifiedDiffView({ diff }: { diff: string }) {
  const { t } = useTranslation();
  if (!diff.trim()) {
    return <div className={styles.diffEmpty}>{t("files.git.noDiffAvailable")}</div>;
  }
  const lines = diff.split("\n");
  return (
    <pre className={styles.diffViewer}>
      {lines.map((line, i) => {
        let cls = styles.diffCtx;
        if (line.startsWith("+++") || line.startsWith("---")) {
          cls = styles.diffMeta;
        } else if (line.startsWith("@@")) {
          cls = styles.diffHunk;
        } else if (line.startsWith("+")) {
          cls = styles.diffAdd;
        } else if (line.startsWith("-")) {
          cls = styles.diffDel;
        } else if (line.startsWith("diff ") || line.startsWith("index ")) {
          cls = styles.diffMeta;
        }
        return (
          <div key={i} className={cls}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}
