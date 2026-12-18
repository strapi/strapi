---
title: Stream Lifecycle
description: 'Explanation of data transfer stream lifecycle and event flow.'
tags:
  - providers
---

# Stream Lifecycle in Data Transfer

## Overview

The transfer process consists of five sequential stages. Each stage follows the same stream lifecycle pattern but handles different types of data:

```mermaid
flowchart LR
    subgraph Process["Transfer Process"]
        subgraph S1["1.Schemas Stage"]
            direction TB
            DB["Database Structure"]
            CT["Content Type Configs"]
            CD["Component Definitions"]
        end

        subgraph S2["2.Entities Stage"]
            direction TB
            AC["Actual Content"]
            CoD["Component Data"]
            DZ["Dynamic Zone Data"]
            MM["Media Metadata"]
        end

        subgraph S3["3.Assets Stage"]
            direction TB
            UF["Upload Files"]
            FM["File Metadata"]
            FV["File Variants/Formats"]
        end

        subgraph S4["4.Links Stage"]
            direction TB
            CTR["Content Type Relations"]
            CR["Component Relations"]
            MR["Media Relations"]
        end

        subgraph S5["5.Configuration Stage"]
            direction TB
            SC["Strapi Configurations"]
            PS["Project Settings"]
            AC2["API Configurations"]
        end

        S1 ==> S2
        S2 ==> S3
        S3 ==> S4
        S4 ==> S5
    end

    %% Styling
    classDef stageClass fill:#f0f0ff,stroke:#d0d0ff,color:black
    classDef itemClass fill:white,stroke:#d0d0ff,color:black
    classDef processClass fill:#fafafa,stroke:#e0e0e0

    class S1,S2,S3,S4,S5 stageClass
    class DB,CT,CD,AC,CoD,DZ,MM,UF,FM,FV,CTR,CR,MR,SC,PS,AC2 itemClass
    class Process processClass

    %% Link styling
    linkStyle 0,1,2,3 stroke:#d0d0ff,stroke-width:2px
```

1. **Schemas Stage**: Content type definitions
   - Transfers database structure
   - Content type configurations
   - Component definitions

2. **Entities Stage**: Content without relations
   - Actual content data
   - Component data
   - Dynamic zone data
   - Media metadata (not files)

3. **Assets Stage**: Media files
   - Files from /uploads folder
   - File metadata
   - File variants/formats

4. **Links Stage**: Relations between entities
   - Content type relations
   - Component relations
   - Media relations

5. **Configuration Stage**: Project settings
   - Strapi configurations
   - Project-specific settings
   - API configurations

## Stream Lifecycle Phases

### 1. Stream Creation Phase

During this phase, the Transfer Engine initializes and connects all necessary streams for the data transfer.

```mermaid
sequenceDiagram
    participant TE as Transfer Engine
    participant SP as Source Provider
    participant TR as Transform Stream
    participant PT as Progress Tracker
    participant DP as Destination Provider

    rect rgb(200, 255, 200)
        Note over TE,DP: Stream Creation Phase
        TE->>SP: createReadStream()
        activate SP
        SP-->>TE: Source Stream
        TE->>TR: createTransformStream()
        activate TR
        TE->>PT: createProgressTracker()
        activate PT
        TE->>DP: createWriteStream()
        activate DP
    end
```

**Process:**

1. The Transfer Engine requests a read stream from the Source Provider
2. A transform stream is created to handle data modifications
3. A progress tracker stream is initialized for monitoring
4. A write stream is requested from the Destination Provider

The transform stream is one `stream-chain` chain. It runs the `global` transforms, then the transforms for the current stage, then the `throttle` delay. The entities and links stages append their own schema filter after these.

**Example Implementation (simplified from `transferSchemas`):**

```typescript
async transferSchemas(): Promise<void> {
  const stage: TransferStage = 'schemas';

  const source = await this.sourceProvider.createSchemasReadStream?.();
  const destination = await this.destinationProvider.createSchemasWriteStream?.();

  // global transforms, then stage transforms, then throttle
  const transform = await this.#createStageTransformStream(stage);
  const tracker = this.#progressTracker(stage, { key: (value: Schema) => value.modelType });

  await this.#transferStage({ stage, source, destination, transform, tracker });
}
```

### 2. Stream Pipeline Phase

This phase represents the active data transfer process where data flows through the connected streams.

```mermaid
sequenceDiagram
    participant SP as Source Provider
    participant TR as Transform Stream
    participant PT as Progress Tracker
    participant DP as Destination Provider

    rect rgb(255, 240, 240)
        Note over SP,DP: Data Flow Through Pipeline

        SP->>TR: Read Data
        Note over SP,TR: 1. Read entities from database

        TR->>PT: Transform Data
        Note over TR,PT: 2. Filter specific content types

        PT->>DP: Track
        Note over PT,DP: 3. Track progress
        PT->>DP: Write
        Note over PT,DP: 4. write to destination
    end
```

**Process:**

1. Source Provider reads data (e.g., from database, file system)
2. Data passes through transform stream for any modifications
3. Progress tracker monitors and reports transfer progress
4. Destination Provider writes processed data

**Key Aspects:**

- Data flows in chunks through the pipeline
- Each stream can process data asynchronously
- Progress events are emitted for monitoring
- Errors are caught and handled at each step

**Example Flow (simplified from `#transferStage`):**

```typescript
const streams: (Readable | Writable)[] = [source];

if (transform) {
  streams.push(transform);
}
if (tracker) {
  streams.push(tracker);
}
streams.push(destination);

const controller = new AbortController();
this.#currentStreamController = controller;

try {
  // resolves once the destination has finished, and closed if it emits 'close'
  await pipeline(streams, { signal: controller.signal });
  this.#emitStageUpdate('finish', stage);
} catch (e) {
  this.#emitStageUpdate('error', stage);
  destination.destroy(e as Error);
  throw e;
}
```

A stage is done only when its destination write stream has finished. File and directory destinations therefore end their JSONL write streams only after the last JSONL file is written, and any write error, such as a line larger than `maxSizeJsonl`, fails the stage.

### 3. Stream Closing Phase

The closing phase handles the cleanup of resources and ensures proper completion of the transfer.

```mermaid
sequenceDiagram
    participant TE as Transfer Engine
    participant SP as Source Provider
    participant TR as Transform Stream
    participant PT as Progress Tracker
    participant DP as Destination Provider

    rect rgb(240, 240, 255)
        Note over TE,DP: Cleanup Process
        SP--xTE: Close Source
        Note over SP,TE: 1. Close database connections

        TR--xTE: Close Transform
        Note over TR,TE: 2. Clear transform buffers

        PT--xTE: Close Tracker
        Note over PT,TE: 3. Final progress update

        DP--xTE: Close Destination
        Note over DP,TE: 4. Commit transactions
    end
```

**Process:**

1. Source stream indicates end of data
2. Transform stream processes final data chunks
3. Progress tracker records final metrics
4. Destination stream completes writing
5. Resources are cleaned up

**Example Implementation:**

```typescript
async close(): Promise<void> {
  this.#closed = true;

  const results = await Promise.allSettled([
    this.sourceProvider.close?.(),
    this.destinationProvider.close?.(),
  ]);

  results.forEach((result) => {
    if (result.status === 'rejected') {
      this.panic(result.reason);
    }
  });
}
```

A transfer that fails before provider closing begins does not use this path. It rolls back, then calls
`#closeAfterError()`, which reports a rejected provider `close()` as a warning and does not call
`panic()`. A failed load of the JSONL stream packages is the exception: no provider has started, so
the engine reports the error and skips both the rollback and `#closeAfterError()`. A failure inside
`close()` itself is different: `close()` sets `#closed` before the provider close calls finish, then
`panic()` throws. Rollback is skipped because `#closed` is already set, and `#closeAfterError()`
returns without closing again, so the partial output is left in place. The local file provider is the
exception: its `close()` removes the partial archive it opened before it rejects.

## Progress Tracking

The transfer engine maintains progress information for each stage:

```mermaid
flowchart LR
    Start[stage::start] -->
    Progress[stage::progress] -->
    Finish[stage::finish]

    Progress -.-> Error[stage::error]
    Start -.-> Skip[stage::skip]

    style Start fill:#c8ffc8
    style Progress fill:#f0f0ff
    style Finish fill:#c8ffc8
    style Error fill:#ffebee
    style Skip fill:#e3f2fd
```

Progress events are emitted throughout the transfer:

- `stage::start`: When a stage begins
- `stage::progress`: During data transfer
- `stage::finish`: When a stage completes
- `stage::error`: If an error occurs
- `stage::skip`: If a stage is skipped

```typescript
interface TransferProgress {
  [stage: TransferStage]: {
    count: number; // Number of items processed
    bytes: number; // Amount of data transferred
    startTime: number; // When stage started
    endTime?: number; // When stage completed
    aggregates?: {
      // Optional grouped metrics
      [key: string]: {
        count: number;
        bytes: number;
      };
    };
  };
}
```
