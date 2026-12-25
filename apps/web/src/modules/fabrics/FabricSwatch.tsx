"use client";

import type { Fabric } from "./fabric-types";
import styles from "./fabrics.module.css";

/** A decorative crop beside the fabric name. The full sample stays in the archive. */
export function FabricSwatch({ fabric }: { fabric: Fabric }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img key={fabric.mainImageUrl} src={fabric.mainImageUrl} className={styles.swatch}
      alt="" draggable={false} decoding="async" loading="lazy"
      onError={event => { event.currentTarget.hidden = true; }} />
  );
}
