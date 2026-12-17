# MistSense — Voice-First Highway Fog & Black-Spot Co-Pilot

**MistSense** is a hands-free, voice-first web co-pilot designed for Indian expressways (demonstrated on the **Mumbai–Pune Expressway via Lonavala / Khandala Ghat**) during winter fog. It fuses real-time visibility weather data with crowdsourced, geohashed hazard pins in Amazon DynamoDB, reasons about ahead-of-vehicle risk using an **AWS Strands Agent** on **Amazon Bedrock**, speaks concise alerts via **Amazon Polly** (`Kajal`, Indian English Neural TTS), and ingests voice hazard reports via **Amazon Transcribe**.

---

## Architecture

```mermaid
flowchart LR
    Driver["Driver Cockpit (React + Vite + Leaflet)"]
    APIGW["Amazon API Gateway (HTTP API + CORS)"]
    CheckLambda["Lambda: check_route"]
    ReportLambda["Lambda: report_hazard"]
    ListLambda["Lambda: list_hazards"]
    Strands["AWS Strands Agent (Python)"]
    Bedrock["Amazon Bedrock (Claude / Nova)"]
    Weather["Open-Meteo Visibility API"]
    Polly["Amazon Polly (Kajal en-IN Neural)"]
    Transcribe["Amazon Transcribe + S3"]
    DDB["Amazon DynamoDB (PK: geohash_5, SK: ts#id, TTL)"]

    Driver -->|"POST /check-route (lat, lng, heading)"| APIGW
    Driver -->|"POST /report-hazard (transcript or audio)"| APIGW
    Driver -->|"GET /hazards"| APIGW

    APIGW --> CheckLambda
    APIGW --> ReportLambda
    APIGW --> ListLambda

    CheckLambda --> Strands
    Strands --> Bedrock
    Strands -->|"query_hazards_ahead (9 geohash cells)"| DDB
    Strands -->|"get_visibility_forecast"| Weather
    CheckLambda -->|"Synthesize spoken alert"| Polly

    ReportLambda -->|"Audio clip (optional)"| Transcribe
    ReportLambda -->|"save_hazard_pin (TTL)"| DDB
    ListLambda -->|"Active pins"| DDB
```

---

## Repository Structure

```text
mistsense/
├── .github/
│   └── workflows/ci.yml            # CI checks for frontend build/lint & backend SAM/Python
├── backend/
│   ├── template.yaml               # AWS SAM template (HTTP API, DynamoDB, S3, Lambdas, IAM)
│   ├── requirements.txt            # strands-agents, boto3, pygeohash, requests
│   └── src/
│       ├── agent/
│       │   ├── copilot_agent.py    # Strands Agent + Bedrock model config + fallback logic
│       │   └── tools.py            # @tool: query_hazards_ahead, get_visibility_forecast, save_hazard_pin
│       ├── handlers/
│       │   ├── check_route.py      # POST /check-route & POST /tts
│       │   ├── report_hazard.py    # POST /report-hazard (Transcribe + DynamoDB put)
│       │   └── list_hazards.py     # GET /hazards
│       └── utils/
│           ├── geo.py              # Geohash-5 encoding, 9-cell neighbors, ahead-cone filter
│           └── polly.py            # Amazon Polly Neural TTS helper ('Kajal' en-IN)
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   │   ├── MapView.jsx         # Dark-mode Leaflet map with rotated car marker & pins
│   │   │   ├── VoiceCoPilot.jsx    # Hands-free mic button, quick presets & audio player
│   │   │   └── DriveSimulator.jsx  # Start/Pause/Speed/Ghat Demo controls
│   │   ├── services/
│   │   │   └── api.js              # API Gateway HTTP client
│   │   ├── App.jsx
│   │   └── main.jsx
│   ├── package.json
│   ├── tailwind.config.js
│   └── .env.example
├── shared/
│   └── mumbai_pune_route.json      # 18 waypoints (Kiwale Pune -> Lonavala Ghat -> Kalamboli Mumbai)
├── .gitignore
└── README.md
```

---

## DynamoDB Schema (`HazardPinsTable`)

| Attribute | Type | Key / Purpose |
| :--- | :--- | :--- |
| `PK` | String | Partition Key — 5-character geohash (`geohash_5`, ~4.9 km × 4.9 km) |
| `SK` | String | Sort Key — `timestamp#pin_id` (UTC ISO-8601 + 8-char hex UUID) |
| `lat` | Number | Latitude of reported hazard |
| `lng` | Number | Longitude of reported hazard |
| `severity` | String | `LOW`, `MEDIUM`, `HIGH`, or `CRITICAL` |
| `description` | String | Extracted concise hazard description |
| `expires_at` | Number | Unix epoch timestamp (seconds) enabled as DynamoDB **TTL** |

---

## Local Development Setup

### Prerequisites
- **Node.js 20+** and `npm`
- **Python 3.11+**
- **AWS SAM CLI** (`sam --version`) and **Docker** (required by `sam local start-api`)
- Configured AWS credentials (`aws configure`) with access to **Amazon Bedrock**, **Amazon Polly**, **Amazon Transcribe**, and **DynamoDB** (or use `VITE_OFFLINE_DEMO=true` for pure frontend simulation without AWS).

### 1. Start the Backend API Locally (`sam local start-api`)

```bash
cd backend
sam build
sam local start-api --port 3000
```

> **Tip:** If you want `sam local start-api` to hit a live DynamoDB table in AWS during local testing, deploy the stack once or pass `--env-vars env.json` pointing `HAZARD_TABLE_NAME` to your dev table and `AWS_REGION` to `ap-south-1` (or your Bedrock-enabled region).

### 2. Start the Frontend Dev Server (`npm run dev`)

Open a second terminal:

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

Open `http://localhost:5173` in Chrome/Edge.

*(Optional pure UI demo without Docker/AWS: set `VITE_OFFLINE_DEMO=true` in `frontend/.env` and restart `npm run dev`.)*

---

## Deploy Backend to AWS

From the `backend/` directory:

```bash
cd backend
sam build && sam deploy --guided
```

During `--guided`, confirm:
- **Stack Name:** `mistsense-dev`
- **AWS Region:** e.g. `ap-south-1` (Mumbai) or `us-east-1` (where your Bedrock model access is enabled)
- **Parameter `BedrockModelId`:** e.g. `anthropic.claude-3-5-sonnet-20241022-v2:0` (or an APAC/US cross-region inference profile ID)
- **Allow SAM CLI IAM role creation:** `Y`

Once deployed, copy the `ApiEndpoint` CloudFormation output (e.g. `https://abc123.execute-api.ap-south-1.amazonaws.com/dev`) into `frontend/.env`:

```env
VITE_API_BASE_URL=https://abc123.execute-api.ap-south-1.amazonaws.com/dev
VITE_OFFLINE_DEMO=false
```

To build the frontend for **AWS Amplify Hosting** or S3/CloudFront:

```bash
cd frontend
npm run build
```

---

## Hackathon Demo Script (Mumbai–Pune Expressway)

1. **Launch & Inspect Route:** Open the MistSense dashboard. The dark-mode Leaflet map shows the 94.5 km corridor from **Kiwale (Pune)** to **Kalamboli (Mumbai)** with fog-prone markers along **Lonavala / Khandala Ghat**.
2. **Simulate Drive:** Click **Start Drive** (or click **Ghat Demo** to jump directly to **Khandala Ghat Crest** before **Amrutanjan Point**).
3. **Live Strands + Polly Alert:** As the car approaches the ghat, `POST /check-route` triggers the Strands Agent, checks Open-Meteo visibility + DynamoDB geohash cells, and speaks the concise warning aloud via **Amazon Polly (`Kajal`)**.
4. **Hands-Free Voice Hazard Report:** Tap the large **amber microphone button** (or click a quick preset like `+ Dense zero-visibility fog bank ahead`). `POST /report-hazard` writes the geohashed pin to DynamoDB with a 2-hour TTL, renders it immediately on the map, and warns approaching drivers.

---

## Model Swapping

In `backend/src/agent/copilot_agent.py`, `BedrockModel` reads `BEDROCK_MODEL_ID` and `AWS_REGION` from environment variables. Update `BedrockModelId` in `backend/template.yaml` (or pass `--parameter-overrides BedrockModelId=...` during `sam deploy`) to switch between Claude, Amazon Nova, or other Bedrock models without code changes.
