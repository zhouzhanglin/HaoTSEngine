using System;

namespace Hao2D
{
    [Serializable]
    public struct SkinSlotData
    {
        public string slotName;
        public AttachmentData[] attachments;
    }

    [Serializable]
    public struct SkinData
    {
        public string name;
        public SkinSlotData[] slots;
    }
}
