"use client";

import { useId, useState } from "react";
import { Button } from "../../../components/ui";
import { dnaFieldLock, dnaFieldSignature, mergeCollectionDna, type DnaChoices, type DnaField } from "./collection-dna-merge";
import type { CollectionDna } from "./collection-types";
import styles from "./dna-conflict-review.module.css";

const labels: Record<DnaField, string> = {
  palette: "色板", fabrics: "面料", moodWords: "情绪词", silhouettes: "廓形",
  referenceFileIds: "参考文件", signatureDetails: "标志性细节",
};
type Vote = { signature: string; source: "local" | "server" };

export function DnaConflictReview({ base, local, server, uncertain, onResolve }: {
  base: CollectionDna; local: CollectionDna; server: CollectionDna; uncertain?: CollectionDna | undefined;
  onResolve: (choices: DnaChoices) => void;
}) {
  const unique = useId();
  const [votes, setVotes] = useState<Partial<Record<DnaField, Vote>>>({});
  const { conflicts } = mergeCollectionDna(base, local, server, {}, uncertain);
  if (!conflicts.length) return <section className={styles.review} aria-label="核对设计方向冲突">
    <p role="status">当前设计方向已无待选择的差异。</p>
    <div><Button type="button" variant="primary" onClick={() => onResolve({})}>保存已核对的版本</Button></div>
  </section>;
  const choices: DnaChoices = {};
  const signature = (field: DnaField) => JSON.stringify([dnaFieldSignature(local, field), dnaFieldSignature(server, field)]);
  for (const field of conflicts) {
    const vote = votes[field];
    if (vote && vote.signature === signature(field)) choices[field] = vote.source;
  }
  return <section className={styles.review} aria-label="核对设计方向冲突">
    <header><h4>核对设计方向</h4><p>以下内容在本页和服务器上都有修改。逐项选择要保存的版本。</p></header>
    {conflicts.map(field => <fieldset key={field}>
      <legend>{labels[field]}</legend>
      <div className={styles.options}>
        {(["local", "server"] as const).map(source => {
          const dna = source === "local" ? local : server;
          const lock = dnaFieldLock(dna, field);
          const caption = source === "local" ? "本页修改" : "服务器版本";
          return <label key={source} className={styles.choice}>
            <span className={styles.caption}>
              <input type="radio" name={`${unique}-${field}`} checked={choices[field] === source}
                aria-label={`${labels[field]}：${caption}`} aria-describedby={`${unique}-${field}-${source}`}
                onChange={() => setVotes(current => ({ ...current, [field]: { signature: signature(field), source } }))} />
              <strong>{caption}</strong>
            </span>
            <span className={styles.values} id={`${unique}-${field}-${source}`}>
              {lock !== undefined && <small>{lock ? "已锁定" : "未锁定"}</small>}
              {field === "palette" ? dna.palette.map((color, index) => <span className={styles.color} key={index}>
                <i aria-hidden="true" style={{ backgroundColor: color.hex }} /><span>{color.name || "未命名颜色"}</span><code>{color.hex}</code>
              </span>) : dna[field].map((entry, index) => <span key={index}>{entry}</span>)}
              {!dna[field].length && <span>未填写</span>}
            </span>
          </label>;
        })}
      </div>
    </fieldset>)}
    <div><Button type="button" variant="primary" disabled={conflicts.some(field => !choices[field])}
      onClick={() => onResolve(choices)}>采用选择并保存</Button></div>
  </section>;
}
