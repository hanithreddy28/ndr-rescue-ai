# Start here

1. Extract this ZIP into a folder called ndr-rescue-ai.
2. Install Python (3.11 or 3.12) and open the extracted folder in VS Code.
3. Open Terminal → New Terminal. Run:

   ```
   pip install -r requirements.txt
   python -m uvicorn app.main:app --port 8000
   ```

4. Open http://127.0.0.1:8000 in Chrome. Select any shipment, open its customer chat, and test it.
5. Read README.md for the real sandbox setup, GitHub and deployment.
6. Before submission check your competition's AI-assisted development rules and understand the walkthrough. Use your own repository and verified deployment links.

**Important:** offline demo and sample replay work without an API key. The real TMS is configured separately. Its tenant-creation endpoint returned an internal error during development, so verify real sandbox writes before submitting.
