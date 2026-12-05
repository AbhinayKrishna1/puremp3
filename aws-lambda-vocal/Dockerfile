FROM public.ecr.aws/lambda/python:3.12

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MODEL_PATH=${LAMBDA_TASK_ROOT}/Kim_Vocal_2.onnx

COPY requirements.txt ${LAMBDA_TASK_ROOT}/
RUN pip install --no-cache-dir -r ${LAMBDA_TASK_ROOT}/requirements.txt

# Pre-bake Kim_Vocal_2.onnx (UVR MDX-Net Flagship Vocal Model) directly into Lambda image
RUN curl -fL --retry 3 "https://huggingface.co/Politrees/UVR_resources/resolve/main/MDXNet_models/Kim_Vocal_2.onnx" -o "${MODEL_PATH}" || \
    curl -fL --retry 3 "https://huggingface.co/seanghay/uvr_models/resolve/main/Kim_Vocal_2.onnx" -o "${MODEL_PATH}"

COPY lambda_function.py ${LAMBDA_TASK_ROOT}/

CMD ["lambda_function.handler"]
