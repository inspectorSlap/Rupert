FROM python:3.12-slim

WORKDIR /app

RUN apt-get update && apt-get install -y \
    libseccomp2 libgomp1 \
    libglib2.0-0 \
    libgl1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Cache font discovery. Workers cannot start the font tools it runs.
RUN MPLCONFIGDIR=/opt/mpl-cache python -c "import matplotlib.font_manager" && chmod -R a+rX /opt/mpl-cache

COPY server.py runner.py isolate.py ./

ENV PORT=8080 PYTHONDONTWRITEBYTECODE=1
USER 65534:65534

CMD ["python", "server.py"]
